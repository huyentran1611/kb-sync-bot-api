import '../../../test/support/quiet-logs.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { VectorStoreService, type UploadFile } from './vector-store.service.js';

const FAKE_SCRIPT = resolve('test/fixtures/fake-upload-script.mjs');

let dir: string;
let stateFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'optibot-vs-'));
  stateFile = join(dir, 'nested', 'vector-store-id');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function service(overrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    API_KEY: 'sk-test',
    VECTOR_STORE_STATE_FILE: stateFile,
    PYTHON_BIN: process.execPath, // run the fixture with node instead of python
    UPLOAD_SCRIPT_PATH: FAKE_SCRIPT,
    UPLOAD_TIMEOUT_MS: 10_000,
    ...overrides,
  };
  return new VectorStoreService({ get: (k: string) => values[k] } as never);
}

/** The vector store id is only known through the state file, so tests seed that file. */
function seedStore(id: string) {
  mkdirSync(join(dir, 'nested'), { recursive: true });
  writeFileSync(stateFile, `${id}\n`);
}

const file = (name: string, extra: Partial<UploadFile> = {}): UploadFile => ({ path: `/tmp/${name}`, name, ...extra });

describe('VectorStoreService', () => {
  beforeEach(() => seedStore('vs_1'));

  it('sends files to the script and returns its per-file results', async () => {
    const results = await service().upload([
      file('a.md', { replaceFileId: 'file-old', attributes: { url: 'https://x/a' } }),
      file('fail.md'),
    ]);
    expect(results.map((r) => [r.name, r.status, r.fileId])).toEqual([
      ['a.md', 'uploaded', 'file-a.md'],
      ['fail.md', 'failed', null],
    ]);
    expect(results[1].error).toMatch(/nope/);
    // payload fields and the API key reached the child process
    const echoed = (results[0] as unknown as { echoed: Record<string, unknown> }).echoed;
    expect(echoed).toEqual({
      replaceFileId: 'file-old',
      attributes: { url: 'https://x/a' },
      key: 'sk-test',
      vectorStoreId: 'vs_1',
    });
  });

  it('does not start the script for an empty list', async () => {
    expect(await service({ PYTHON_BIN: 'definitely-not-a-real-python' }).upload([])).toEqual([]);
  });

  it('reports a non-zero exit code with the script stderr', async () => {
    await expect((seedStore('vs_crash'), service()).upload([file('a.md')])).rejects.toThrow(
      /exited with code 3.*Traceback: boom/s,
    );
  });

  it('rejects invalid JSON output', async () => {
    await expect((seedStore('vs_garbage'), service()).upload([file('a.md')])).rejects.toThrow(/invalid JSON/);
  });

  it('explains how to fix a missing Python executable', async () => {
    await expect(service({ PYTHON_BIN: 'definitely-not-a-real-python' }).upload([file('a.md')])).rejects.toThrow(
      /PYTHON_BIN/,
    );
  });

  it('kills the script when it exceeds the timeout', async () => {
    await expect(
      (seedStore('vs_hang'), service({ UPLOAD_TIMEOUT_MS: 400 })).upload([file('a.md')]),
    ).rejects.toThrow(/timed out/);
  });

  describe('vector store id', () => {
    const echoedId = (results: unknown[]) => (results[0] as { echoed: { vectorStoreId: string | null } }).echoed.vectorStoreId;
    // these tests start from the very first run: no state file yet
    beforeEach(() => rmSync(join(dir, 'nested'), { recursive: true, force: true }));

    it('lets the script create a vector store on the first run and saves its id', async () => {
      const results = await service().upload([file('a.md')]);
      expect(echoedId(results)).toBeNull();
      expect(readFileSync(stateFile, 'utf8').trim()).toBe('vs_created'); // parent folder was created too
    });

    it('reuses the saved id on the next run instead of creating another store', async () => {
      const svc = service();
      await svc.upload([file('a.md')]);
      expect(echoedId(await svc.upload([file('b.md')]))).toBe('vs_created');
    });

    it('uses an id written into the state file by hand', async () => {
      seedStore('vs_mine');
      expect(echoedId(await service().upload([file('a.md')]))).toBe('vs_mine');
      expect(readFileSync(stateFile, 'utf8').trim()).toBe('vs_mine'); // not overwritten
    });

    it('does not rewrite the state file when a store already exists', async () => {
      seedStore('vs_mine');
      writeFileSync(stateFile, 'vs_mine\n');
      const before = readFileSync(stateFile, 'utf8');
      await service().upload([file('a.md')]);
      expect(readFileSync(stateFile, 'utf8')).toBe(before);
    });

    it('ignores a blank state file', async () => {
      seedStore('   ');
      expect(echoedId(await service().upload([file('a.md')]))).toBeNull();
    });

    it('still returns the results when the id cannot be saved', async () => {
      // a plain file where the state folder should be makes mkdir fail
      writeFileSync(join(dir, 'nested'), 'not a folder');
      const results = await service().upload([file('a.md')]);
      expect(results[0].status).toBe('uploaded');
    });
  });
});
