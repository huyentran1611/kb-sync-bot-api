import { BadGatewayException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleGenAI } from '@google/genai';
import OpenAI from 'openai';
import type { Env } from '../../config/env.js';
import { detectProvider } from '../ai/provider.js';
import { VectorStoreService } from '../vector-store/vector-store.service.js';

export interface HistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** A document the answer was taken from: its id at the provider and the file name it was uploaded as. */
export interface Citation {
  fileId: string;
  filename: string;
}

export interface AskParams {
  instructions: string;
  history: HistoryMessage[];
  message: string;
}

export interface AskResult {
  text: string;
  citations: Citation[];
}

/**
 * Answers questions from the uploaded documents. Works with an OpenAI key (Responses API + file_search)
 * or a Gemini key (generateContent + File Search); the provider is picked from the API key.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private openai?: OpenAI;
  private gemini?: GoogleGenAI;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly vectorStore: VectorStoreService,
  ) {}

  async ask(params: AskParams): Promise<AskResult> {
    const apiKey = this.config.get('API_KEY', { infer: true });
    const provider = detectProvider(apiKey);
    const storeId = await this.vectorStore.currentVectorStoreId();
    if (!storeId) {
      throw new ServiceUnavailableException('No documents have been uploaded yet. Run the sync first (npm run sync).');
    }

    try {
      return provider === 'openai' ? await this.askOpenAi(apiKey, storeId, params) : await this.askGemini(apiKey, storeId, params);
    } catch (err) {
      this.logger.error(`${provider} request failed: ${err instanceof Error ? err.message : err}`);
      throw new BadGatewayException('The assistant could not answer right now. Please try again.');
    }
  }

  private async askOpenAi(apiKey: string, storeId: string, { instructions, history, message }: AskParams): Promise<AskResult> {
    this.openai ??= new OpenAI({ apiKey });
    const response = await this.openai.responses.create({
      model: this.config.get('CHAT_MODEL', { infer: true }),
      instructions,
      input: [...history, { role: 'user', content: message }],
      tools: [{ type: 'file_search', vector_store_ids: [storeId], max_num_results: this.config.get('CHAT_SEARCH_RESULTS', { infer: true }) }],
    });
    return extractAnswer(response);
  }

  private async askGemini(apiKey: string, storeId: string, { instructions, history, message }: AskParams): Promise<AskResult> {
    this.gemini ??= new GoogleGenAI({ apiKey });
    const response = await this.gemini.models.generateContent({
      model: this.config.get('CHAT_MODEL', { infer: true }),
      contents: [...history, { role: 'user', content: message }].map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      config: {
        systemInstruction: instructions,
        tools: [{ fileSearch: { fileSearchStoreNames: [storeId], topK: this.config.get('CHAT_SEARCH_RESULTS', { infer: true }) } }],
      },
    });
    return extractGeminiAnswer(response);
  }
}

interface OutputLike {
  output?: {
    type: string;
    content?: { type: string; text?: string; annotations?: { type: string; file_id?: string; filename?: string }[] }[];
  }[];
}

/** Collect the answer text and its file citations from an OpenAI Responses API result. */
export function extractAnswer(response: OutputLike): AskResult {
  const texts: string[] = [];
  const citations = new Map<string, Citation>();

  for (const item of response.output ?? []) {
    if (item.type !== 'message') continue;
    for (const part of item.content ?? []) {
      if (part.type !== 'output_text') continue;
      if (part.text) texts.push(part.text);
      for (const a of part.annotations ?? []) {
        if (a.type === 'file_citation' && a.file_id && !citations.has(a.file_id)) {
          citations.set(a.file_id, { fileId: a.file_id, filename: a.filename ?? '' });
        }
      }
    }
  }
  return { text: texts.join('\n').trim(), citations: [...citations.values()] };
}

interface GeminiResponseLike {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    groundingMetadata?: { groundingChunks?: { retrievedContext?: { documentName?: string; title?: string } }[] };
  }[];
}

/** Collect the answer text and the documents it was grounded on from a Gemini generateContent result. */
export function extractGeminiAnswer(response: GeminiResponseLike): AskResult {
  const candidate = response.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .filter((p) => p.text && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();

  const citations = new Map<string, Citation>();
  for (const chunk of candidate?.groundingMetadata?.groundingChunks ?? []) {
    const doc = chunk.retrievedContext;
    const fileId = doc?.documentName;
    if (fileId && !citations.has(fileId)) citations.set(fileId, { fileId, filename: doc?.title ?? '' });
  }
  return { text, citations: [...citations.values()] };
}
