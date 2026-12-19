import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { Env } from '../../config/env.js';
import { detectProvider, type AiProvider } from '../ai/provider.js';

export interface UploadFile {
  /** Absolute path of the Markdown file. */
  path: string;
  /** File name stored at the provider (shown in citations), e.g. "add-youtube-video.md". */
  name: string;
  /** Previous version to delete once the new one is live. */
  replaceFileId?: string | null;
  attributes?: Record<string, string>;
}

export interface UploadResult {
  path: string;
  name: string;
  status: 'uploaded' | 'failed';
  fileId: string | null;
  usageBytes: number | null;
  estimatedChunks: number | null;
  error: string | null;
}

export interface RemoveResult {
  fileId: string;
  status: 'removed' | 'failed';
  error: string | null;
}

interface ScriptOutput {
  vectorStoreId?: string;
  vectorStoreCreated?: boolean;
  results: UploadResult[];
  removed?: RemoveResult[];
}

interface SavedStore {
  provider: AiProvider;
  id: string;
}

/** The state file holds {"provider","id"}; an id written by hand (no JSON) is taken to belong to the current provider. */
function parseState(raw: string, current: AiProvider): SavedStore {
  try {
    const parsed = JSON.parse(raw) as Partial<SavedStore>;
    if (parsed && typeof parsed.id === 'string' && (parsed.provider === 'openai' || parsed.provider === 'gemini')) return { provider: parsed.provider, id: parsed.id };
  } catch {
    // not JSON: fall through to the bare id
  }
  return { provider: current, id: raw };
}

/** Uploads Markdown files to the provider's vector store (OpenAI) or file search store (Gemini) by running scripts/upload_to_vector_store.py. */
@Injectable()
export class VectorStoreService {
  private readonly logger = new Logger(VectorStoreService.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  async upload(files: UploadFile[]): Promise<UploadResult[]> {
    if (files.length === 0) return [];

    const vectorStoreId = await this.currentVectorStoreId();
    const parsed = await this.callScript({ vectorStoreId, files });
    if (parsed.vectorStoreCreated && parsed.vectorStoreId) await this.rememberVectorStoreId(parsed.vectorStoreId);
    return parsed.results;
  }

  /**
   * Take files out of the store (articles that no longer exist on the support site).
   * One entry per id, in order; with no store yet there is nothing to remove, so every id counts as removed.
   */
  async remove(fileIds: string[]): Promise<RemoveResult[]> {
    if (fileIds.length === 0) return [];
    const vectorStoreId = await this.currentVectorStoreId();
    if (!vectorStoreId) return fileIds.map((fileId) => ({ fileId, status: 'removed' as const, error: null }));

    const parsed = await this.callScript({ vectorStoreId, files: [], deleteFileIds: fileIds });
    const byId = new Map((parsed.removed ?? []).map((r) => [r.fileId, r]));
    return fileIds.map((fileId) => byId.get(fileId) ?? { fileId, status: 'failed' as const, error: 'the upload script did not report this file' });
  }

  private async callScript(payload: Record<string, unknown>): Promise<ScriptOutput> {
    const stdout = await this.runScript(JSON.stringify(payload));
    let parsed: ScriptOutput;
    try {
      parsed = JSON.parse(stdout) as ScriptOutput;
    } catch {
      throw new Error(`Upload script returned invalid JSON: ${stdout.slice(0, 300)}`);
    }
    if (!Array.isArray(parsed.results)) {
      throw new Error('Upload script returned no results');
    }
    return parsed;
  }

  /**
   * The id saved when the store was created on an earlier run, or undefined before the first upload.
   * A store saved for the other provider (the API key was swapped) is not usable, so it counts as missing.
   */
  async currentVectorStoreId(): Promise<string | undefined> {
    let raw: string;
    try {
      raw = (await readFile(this.stateFile(), 'utf8')).trim();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
    if (!raw) return undefined;
    const provider = detectProvider(this.config.get('API_KEY', { infer: true }));
    const saved = parseState(raw, provider);
    return saved.provider === provider ? saved.id : undefined;
  }

  /** Keep the id of a vector store created by the script, so later runs reuse it instead of creating another. */
  private async rememberVectorStoreId(id: string): Promise<void> {
    const file = this.stateFile();
    try {
      await mkdir(dirname(file), { recursive: true });
      const provider = detectProvider(this.config.get('API_KEY', { infer: true }));
      await writeFile(file, `${JSON.stringify({ provider, id })}\n`, 'utf8');
      this.logger.log(`Created vector store ${id}; saved to ${file} and reused from now on. To use another store, replace the id in that file.`);
    } catch (err) {
      // the files are already uploaded, so do not fail the run; make the id impossible to miss instead
      this.logger.error(`Created vector store ${id} but could not save it to ${file} (${String(err)}). Write the id into that file or the next run will create another vector store.`);
    }
  }

  private stateFile(): string {
    return resolve(this.config.get('VECTOR_STORE_STATE_FILE', { infer: true }));
  }

  private runScript(stdin: string): Promise<string> {
    const bin = this.config.get('PYTHON_BIN', { infer: true });
    const script = resolve(this.config.get('UPLOAD_SCRIPT_PATH', { infer: true }));
    const timeoutMs = this.config.get('UPLOAD_TIMEOUT_MS', { infer: true });

    return new Promise((resolvePromise, reject) => {
      const child = spawn(bin, [script], {
        env: {
          ...process.env,
          API_KEY: this.config.get('API_KEY', { infer: true }),
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderrTail = '';
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const timer = setTimeout(() => {
        child.kill();
        done(() => reject(new Error(`Upload script timed out after ${timeoutMs}ms`)));
      }, timeoutMs);

      child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
      child.stderr.setEncoding('utf8').on('data', (d: string) => {
        stderrTail = (stderrTail + d).slice(-2000);
        for (const line of d.split(/\r?\n/)) {
          if (line.trim()) this.logger.log(`[python] ${line.trim()}`);
        }
      });

      child.on('error', (err: NodeJS.ErrnoException) => {
        const hint = err.code === 'ENOENT' ? ` ("${bin}" not found - install Python 3 or fix PYTHON_BIN)` : '';
        done(() => reject(new Error(`Could not start upload script${hint}: ${err.message}`, { cause: err })));
      });
      child.on('close', (code) => {
        if (code === 0) done(() => resolvePromise(stdout));
        else done(() => reject(new Error(`Upload script exited with code ${code}: ${stderrTail.trim().split('\n').slice(-3).join(' | ')}`)));
      });

      child.stdin.on('error', () => undefined); // process may exit before reading stdin
      child.stdin.end(stdin);
    });
  }
}
