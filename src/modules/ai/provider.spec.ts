import { detectProvider } from './provider.js';

describe('detectProvider', () => {
  it('recognises OpenAI keys, including project keys', () => {
    expect(detectProvider('sk-abc')).toBe('openai');
    expect(detectProvider('sk-proj-abc')).toBe('openai');
  });

  it('recognises Gemini keys', () => {
    expect(detectProvider('AIzaSyExample')).toBe('gemini');
    expect(detectProvider('AQ.Ab8Example')).toBe('gemini');
  });

  it('ignores surrounding whitespace', () => {
    expect(detectProvider('  AIzaSyExample\n')).toBe('gemini');
  });

  it.each(['', 'abc', 'Bearer sk-abc', 'aiza-lowercase'])('rejects %j with a message that names API_KEY', (key) => {
    expect(() => detectProvider(key)).toThrow(/API_KEY/);
  });
});
