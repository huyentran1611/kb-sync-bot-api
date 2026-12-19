import { NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { createTestDataSource } from '../../../test/support/test-db.js';
import { Article, ArticleStatus } from '../articles/article.entity.js';
import { ChatMessage, ChatRole } from './chat-message.entity.js';
import { ChatService } from './chat.service.js';
import { Conversation } from './conversation.entity.js';
import type { AskParams, AskResult } from './ai.service.js';
import { OPTIBOT_SYSTEM_PROMPT } from './prompts.js';

describe('ChatService', () => {
  let ds: DataSource;
  let service: ChatService;
  let ask: ReturnType<typeof vi.fn<(p: AskParams) => Promise<AskResult>>>;
  let historyLimit: number;
  let conversationsLimit: number;

  const seedArticle = (n: number, over: Partial<Article> = {}) =>
    ds.getRepository(Article).save(
      ds.getRepository(Article).create({
        externalId: String(n),
        title: `Article ${n}`,
        slug: `article-${n}`,
        url: `https://support.optisigns.com/hc/en-us/articles/${n}`,
        markdownPath: `article-${n}.md`,
        contentHash: 'h',
        vectorFileId: `file-${n}`,
        status: ArticleStatus.New,
        lastCrawledAt: new Date(),
        ...over,
      }),
    );

  beforeEach(async () => {
    ds = await createTestDataSource();
    historyLimit = 10;
    conversationsLimit = 50;
    ask = vi.fn();
    service = new ChatService(
      { get: (k: string) => ({ CHAT_HISTORY_LIMIT: historyLimit, CHAT_CONVERSATIONS_LIMIT: conversationsLimit })[k] } as never,
      { ask } as never,
      ds.getRepository(Conversation),
      ds.getRepository(ChatMessage),
      ds.getRepository(Article),
    );
  });
  afterEach(() => ds.destroy());

  it('starts a conversation, answers with the mandatory system prompt and resolves sources from citations', async () => {
    await seedArticle(1, { title: 'Add YouTube Video' });
    ask.mockResolvedValue({ text: '1. Open the app.', citations: [{ fileId: 'file-1', filename: 'article-1.md' }] });

    const reply = await service.sendMessage(null, 'How do I add a YouTube video?');

    expect(reply.answer).toBe('1. Open the app.');
    expect(reply.sources).toEqual([{ title: 'Add YouTube Video', url: 'https://support.optisigns.com/hc/en-us/articles/1' }]);
    expect(reply.conversationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(ask).toHaveBeenCalledWith({
      instructions: OPTIBOT_SYSTEM_PROMPT,
      history: [],
      message: 'How do I add a YouTube video?',
    });
  });

  it('persists both messages (user first) with sources', async () => {
    await seedArticle(1);
    ask.mockResolvedValue({ text: 'A', citations: [{ fileId: 'file-1', filename: 'article-1.md' }] });
    const { conversationId } = await service.sendMessage(undefined, 'Q');

    const conv = await service.getConversation(conversationId);
    expect(conv.messages.map((m) => [m.role, m.content])).toEqual([
      [ChatRole.User, 'Q'],
      [ChatRole.Assistant, 'A'],
    ]);
    expect(conv.messages[0].sources).toEqual([]);
    expect(conv.messages[1].sources).toHaveLength(1);
  });

  it('continues a conversation and sends the previous messages as history', async () => {
    ask.mockResolvedValueOnce({ text: 'A1', citations: [] }).mockResolvedValueOnce({ text: 'A2', citations: [] });
    const first = await service.sendMessage(null, 'Q1');
    const second = await service.sendMessage(first.conversationId, 'Q2');

    expect(second.conversationId).toBe(first.conversationId);
    expect(ask.mock.calls[1][0].history).toEqual([
      { role: 'user', content: 'Q1' },
      { role: 'assistant', content: 'A1' },
    ]);
    expect((await service.getConversation(first.conversationId)).messages).toHaveLength(4);
  });

  it('limits history to CHAT_HISTORY_LIMIT most recent messages (oldest first)', async () => {
    historyLimit = 2;
    ask.mockResolvedValue({ text: 'A', citations: [] });
    const first = await service.sendMessage(null, 'Q1');
    await service.sendMessage(first.conversationId, 'Q2');
    await service.sendMessage(first.conversationId, 'Q3');
    expect(ask.mock.calls[2][0].history.map((m) => m.content)).toEqual(['Q2', 'A']);

    historyLimit = 0;
    await service.sendMessage(first.conversationId, 'Q4');
    expect(ask.mock.calls[3][0].history).toEqual([]);
  });

  it('404s for an unknown conversation and does not call OpenAI', async () => {
    await expect(service.sendMessage('00000000-0000-4000-8000-000000000000', 'hi')).rejects.toBeInstanceOf(NotFoundException);
    expect(ask).not.toHaveBeenCalled();
  });

  it('stores nothing when the model call fails', async () => {
    ask.mockRejectedValue(new Error('upstream'));
    await expect(service.sendMessage(null, 'Q')).rejects.toThrow('upstream');
    expect(await ds.getRepository(Conversation).count()).toBe(0);
    expect(await ds.getRepository(ChatMessage).count()).toBe(0);
  });

  it('lists conversations, newest activity first, with a preview of the first question', async () => {
    ask.mockResolvedValue({ text: 'A', citations: [] });
    const a = await service.sendMessage(null, 'First conversation question');
    const b = await service.sendMessage(null, 'Second conversation question');
    await service.sendMessage(a.conversationId, 'follow up');

    const list = await service.listConversations();
    expect(list.map((c) => c.id)).toEqual([a.conversationId, b.conversationId]);
    expect(list[0].preview).toBe('First conversation question');
  });

  it('lists at most CHAT_CONVERSATIONS_LIMIT conversations', async () => {
    ask.mockResolvedValue({ text: 'A', citations: [] });
    for (const q of ['one', 'two', 'three']) await service.sendMessage(null, q);
    conversationsLimit = 2;
    expect((await service.listConversations()).map((c) => c.preview)).toEqual(['three', 'two']);
  });

  describe('resolveSources', () => {
    it('falls back to the cited filename when the file id is unknown', async () => {
      await seedArticle(1, { vectorFileId: 'file-other' });
      const out = await service.resolveSources('x', [{ fileId: 'file-gone', filename: 'article-1.md' }]);
      expect(out.map((s) => s.title)).toEqual(['Article 1']);
    });

    it('adds "Article URL:" lines from the answer, using the article title when known', async () => {
      await seedArticle(2, { title: 'Playlists' });
      const answer = [
        'See the guide.',
        'Article URL: https://support.optisigns.com/hc/en-us/articles/2.',
        'Article URL: https://example.com/unknown',
      ].join('\n');
      expect(await service.resolveSources(answer, [])).toEqual([
        { title: 'Playlists', url: 'https://support.optisigns.com/hc/en-us/articles/2' },
        { title: 'https://example.com/unknown', url: 'https://example.com/unknown' },
      ]);
    });

    it('deduplicates and caps at 3 sources', async () => {
      for (let i = 1; i <= 5; i++) await seedArticle(i);
      const citations = [1, 2, 3, 4, 5].map((i) => ({ fileId: `file-${i}`, filename: `article-${i}.md` }));
      const out = await service.resolveSources(
        'Article URL: https://support.optisigns.com/hc/en-us/articles/1',
        [...citations, citations[0]],
      );
      expect(out.map((s) => s.title)).toEqual(['Article 1', 'Article 2', 'Article 3']);
    });

    it('returns no sources when nothing is cited', async () => {
      expect(await service.resolveSources("I don't know.", [])).toEqual([]);
    });
  });
});
