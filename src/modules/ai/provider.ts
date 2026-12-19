export type AiProvider = 'openai' | 'gemini';

/** Which provider an API key belongs to, from its prefix: OpenAI keys start with "sk-", Gemini keys with "AIza" or "AQ.". */
export function detectProvider(apiKey: string): AiProvider {
  const key = apiKey.trim();
  if (key.startsWith('sk-')) return 'openai';
  if (key.startsWith('AIza') || key.startsWith('AQ.')) return 'gemini';
  throw new Error('API_KEY is not a recognised key: expected an OpenAI key ("sk-...") or a Gemini key ("AIza..." or "AQ....")');
}
