import { BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import '../../../test/support/quiet-logs.js';
import { AiService, extractAnswer, extractGeminiAnswer } from './ai.service.js';
import { OPTIBOT_SYSTEM_PROMPT } from './prompts.js';

const { create, clientOptions, generateContent, geminiOptions } = vi.hoisted(() => ({
  create: vi.fn(),
  clientOptions: vi.fn(),
  generateContent: vi.fn(),
  geminiOptions: vi.fn(),
}));
vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = { generateContent };
    constructor(options: unknown) {
      geminiOptions(options);
    }
  },
}));
vi.mock('openai', () => ({
  default: class {
    responses = { create };
    constructor(options: unknown) {
      clientOptions(options);
    }
  },
}));

describe('extractAnswer', () => {
  it('joins text parts and collects unique file citations', () => {
    const out = extractAnswer({
      output: [
        { type: 'file_search_call' },
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: 'Step one.',
              annotations: [
                { type: 'file_citation', file_id: 'file-1', filename: 'add-youtube.md' },
                { type: 'file_citation', file_id: 'file-1', filename: 'add-youtube.md' },
                { type: 'url_citation' },
              ],
            },
            { type: 'output_text', text: 'Step two.', annotations: [{ type: 'file_citation', file_id: 'file-2', filename: 'b.md' }] },
            { type: 'refusal' },
          ],
        },
      ],
    });
    expect(out.text).toBe('Step one.\nStep two.');
    expect(out.citations).toEqual([
      { fileId: 'file-1', filename: 'add-youtube.md' },
      { fileId: 'file-2', filename: 'b.md' },
    ]);
  });

  it('copes with an empty response', () => {
    expect(extractAnswer({})).toEqual({ text: '', citations: [] });
  });
});

describe('AiService (OpenAI key)', () => {
  const settings: Record<string, unknown> = { API_KEY: 'sk-test', CHAT_MODEL: 'gpt-test', CHAT_SEARCH_RESULTS: 7 };
  const service = (storeId: string | null = 'vs_1') =>
    new AiService({ get: (k: string) => settings[k] } as never, { currentVectorStoreId: async () => storeId ?? undefined } as never);
  const answer = (text: string) => ({ output: [{ type: 'message', content: [{ type: 'output_text', text, annotations: [] }] }] });

  beforeEach(() => {
    create.mockReset();
    clientOptions.mockReset();
  });

  it('asks the configured model with file_search on the saved vector store', async () => {
    create.mockResolvedValue(answer('Open the app.'));
    const out = await service().ask({
      instructions: OPTIBOT_SYSTEM_PROMPT,
      history: [{ role: 'user', content: 'earlier' }],
      message: 'How do I add a YouTube video?',
    });

    expect(out).toEqual({ text: 'Open the app.', citations: [] });
    expect(clientOptions).toHaveBeenCalledWith({ apiKey: 'sk-test' });
    expect(create).toHaveBeenCalledWith({
      model: 'gpt-test',
      instructions: OPTIBOT_SYSTEM_PROMPT,
      input: [
        { role: 'user', content: 'earlier' },
        { role: 'user', content: 'How do I add a YouTube video?' },
      ],
      tools: [{ type: 'file_search', vector_store_ids: ['vs_1'], max_num_results: 7 }],
    });
  });

  it('says to run the sync when nothing has been uploaded yet, without calling OpenAI', async () => {
    await expect(service(null).ask({ instructions: 'i', history: [], message: 'hi' })).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(create).not.toHaveBeenCalled();
  });

  it('turns an OpenAI failure into a 502 that does not leak the details', async () => {
    create.mockRejectedValue(new Error('401 Incorrect API key provided: sk-secret'));
    const err = await service().ask({ instructions: 'i', history: [], message: 'hi' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadGatewayException);
    expect(JSON.stringify((err as BadGatewayException).getResponse())).not.toMatch(/sk-/);
  });

  it('reuses one client for later questions', async () => {
    create.mockResolvedValue(answer('ok'));
    const svc = service();
    await svc.ask({ instructions: 'i', history: [], message: 'a' });
    await svc.ask({ instructions: 'i', history: [], message: 'b' });
    expect(clientOptions).toHaveBeenCalledTimes(1);
  });
});

describe('extractGeminiAnswer', () => {
  it('joins the text parts, skips thoughts and collects unique grounded documents', () => {
    const out = extractGeminiAnswer({
      candidates: [
        {
          content: { parts: [{ text: 'thinking', thought: true }, { text: 'Open ' }, { text: 'the app.' }] },
          groundingMetadata: {
            groundingChunks: [
              { retrievedContext: { documentName: 'fileSearchStores/s/documents/d1', title: 'add-youtube.md' } },
              { retrievedContext: { documentName: 'fileSearchStores/s/documents/d1', title: 'add-youtube.md' } },
              { retrievedContext: { documentName: 'fileSearchStores/s/documents/d2', title: 'b.md' } },
              {},
            ],
          },
        },
      ],
    });
    expect(out.text).toBe('Open the app.');
    expect(out.citations).toEqual([
      { fileId: 'fileSearchStores/s/documents/d1', filename: 'add-youtube.md' },
      { fileId: 'fileSearchStores/s/documents/d2', filename: 'b.md' },
    ]);
  });

  it('returns an empty answer when there are no candidates', () => {
    expect(extractGeminiAnswer({})).toEqual({ text: '', citations: [] });
  });
});

describe('AiService (Gemini key)', () => {
  const settings: Record<string, unknown> = { API_KEY: 'AIzaTest', CHAT_MODEL: 'gemini-test', CHAT_SEARCH_RESULTS: 4 };
  const service = (storeId: string | null = 'fileSearchStores/s1') =>
    new AiService({ get: (k: string) => settings[k] } as never, { currentVectorStoreId: async () => storeId ?? undefined } as never);

  beforeEach(() => {
    generateContent.mockReset();
    geminiOptions.mockReset();
    create.mockReset();
  });

  it('asks Gemini with the File Search tool on the saved store and the system prompt', async () => {
    generateContent.mockResolvedValue({ candidates: [{ content: { parts: [{ text: 'Open the app.' }] } }] });
    const out = await service().ask({
      instructions: OPTIBOT_SYSTEM_PROMPT,
      history: [
        { role: 'user', content: 'earlier question' },
        { role: 'assistant', content: 'earlier answer' },
      ],
      message: 'How do I add a YouTube video?',
    });

    expect(out).toEqual({ text: 'Open the app.', citations: [] });
    expect(geminiOptions).toHaveBeenCalledWith({ apiKey: 'AIzaTest' });
    expect(create).not.toHaveBeenCalled(); // OpenAI is not touched
    expect(generateContent).toHaveBeenCalledWith({
      model: 'gemini-test',
      contents: [
        { role: 'user', parts: [{ text: 'earlier question' }] },
        { role: 'model', parts: [{ text: 'earlier answer' }] },
        { role: 'user', parts: [{ text: 'How do I add a YouTube video?' }] },
      ],
      config: {
        systemInstruction: OPTIBOT_SYSTEM_PROMPT,
        tools: [{ fileSearch: { fileSearchStoreNames: ['fileSearchStores/s1'], topK: 4 } }],
      },
    });
  });

  it('says to run the sync when nothing has been uploaded yet', async () => {
    await expect(service(null).ask({ instructions: 'i', history: [], message: 'hi' })).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it('turns a Gemini failure into a 502 that does not leak the key', async () => {
    generateContent.mockRejectedValue(new Error('API key not valid: AIzaSecret'));
    const err = await service().ask({ instructions: 'i', history: [], message: 'hi' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadGatewayException);
    expect(JSON.stringify((err as BadGatewayException).getResponse())).not.toMatch(/AIza/);
  });
});

describe('AiService with an unrecognised key', () => {
  it('fails with a message that names API_KEY', async () => {
    const svc = new AiService({ get: () => 'nonsense' } as never, { currentVectorStoreId: async () => 'x' } as never);
    await expect(svc.ask({ instructions: 'i', history: [], message: 'hi' })).rejects.toThrow(/API_KEY/);
  });
});
