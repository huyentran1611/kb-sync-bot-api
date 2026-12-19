import type { DataSource } from 'typeorm';
import { createTestDataSource } from '../../test/support/test-db.js';
import { Article, ArticleStatus } from '../modules/articles/article.entity.js';
import { ChatMessage, ChatRole } from '../modules/chat/chat-message.entity.js';
import { Conversation } from '../modules/chat/conversation.entity.js';
import { SyncJob, SyncStatus, SyncTrigger } from '../modules/sync/sync-job.entity.js';

const articleData = (n: number): Partial<Article> => ({
  externalId: String(n),
  title: `Article ${n}`,
  slug: `article-${n}`,
  url: `https://support.example.com/articles/${n}`,
  markdownPath: `article-${n}.md`,
  contentHash: 'a'.repeat(64),
  lastCrawledAt: new Date('2026-12-01T00:00:00Z'),
});

describe('entities', () => {
  let ds: DataSource;
  beforeEach(async () => {
    ds = await createTestDataSource();
  });
  afterEach(() => ds.destroy());

  it('creates the four tables', () => {
    const tables = ds.entityMetadatas.map((m) => m.tableName).sort();
    expect(tables).toEqual(['articles', 'chat_messages', 'conversations', 'sync_jobs']);
  });

  describe('Article', () => {
    it('applies defaults and generates id and timestamps', async () => {
      const saved = await ds.getRepository(Article).save(ds.getRepository(Article).create(articleData(1)));
      const found = await ds.getRepository(Article).findOneByOrFail({ id: saved.id });
      expect(found.status).toBe(ArticleStatus.New);
      expect(found.vectorFileId).toBeNull();
      expect(found.lastSyncedAt).toBeNull();
      expect(found.createdAt).toBeInstanceOf(Date);
      expect(found.id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('rejects a duplicate external_id', async () => {
      const repo = ds.getRepository(Article);
      await repo.save(repo.create(articleData(1)));
      await expect(repo.save(repo.create({ ...articleData(2), externalId: '1' }))).rejects.toThrow();
    });

    it('rejects a duplicate slug', async () => {
      const repo = ds.getRepository(Article);
      await repo.save(repo.create(articleData(1)));
      await expect(repo.save(repo.create({ ...articleData(2), slug: 'article-1' }))).rejects.toThrow();
    });
  });

  describe('SyncJob', () => {
    it('starts as a running manual job with zero counters', async () => {
      const repo = ds.getRepository(SyncJob);
      const saved = await repo.save(repo.create({ startedAt: new Date() }));
      const found = await repo.findOneByOrFail({ id: saved.id });
      expect(found).toMatchObject({ status: SyncStatus.Running, trigger: SyncTrigger.Manual, errorMessage: null, completedAt: null });
      // pg-mem hands column defaults of type int back as strings, real Postgres as numbers
      expect([found.totalArticles, found.addedCount, found.updatedCount, found.skippedCount].map(Number)).toEqual([0, 0, 0, 0]);
    });
  });

  describe('Conversation and ChatMessage', () => {
    it('stores messages with sources under a conversation', async () => {
      const conversation = await ds.getRepository(Conversation).save({});
      const messages = ds.getRepository(ChatMessage);
      // saved one by one: pg-mem cannot apply a jsonb column default inside a multi-row INSERT
      await messages.save({ conversationId: conversation.id, role: ChatRole.User, content: 'How do I add a YouTube video?' });
      await messages.save({
        conversationId: conversation.id,
        role: ChatRole.Assistant,
        content: 'Open the editor first.',
        sources: [{ title: 'Add YouTube', url: 'https://support.example.com/a/1' }],
      });

      const loaded = await ds.getRepository(Conversation).findOneOrFail({ where: { id: conversation.id }, relations: { messages: true } });
      expect(loaded.messages).toHaveLength(2);
      const user = loaded.messages.find((m) => m.role === ChatRole.User)!;
      const assistant = loaded.messages.find((m) => m.role === ChatRole.Assistant)!;
      // real Postgres returns the jsonb default as []; pg-mem returns the text "[]"
      const asJson = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);
      expect(asJson(user.sources)).toEqual([]);
      expect(asJson(assistant.sources)).toEqual([{ title: 'Add YouTube', url: 'https://support.example.com/a/1' }]);
    });

    it('deletes messages together with their conversation', async () => {
      const conversation = await ds.getRepository(Conversation).save({});
      await ds.getRepository(ChatMessage).save({ conversationId: conversation.id, role: ChatRole.User, content: 'hi' });
      await ds.getRepository(Conversation).delete({ id: conversation.id });
      expect(await ds.getRepository(ChatMessage).count()).toBe(0);
    });

    it('rejects a message for a conversation that does not exist', async () => {
      await expect(
        ds.getRepository(ChatMessage).save({ conversationId: '00000000-0000-4000-8000-000000000000', role: ChatRole.User, content: 'x' }),
      ).rejects.toThrow();
    });
  });
});
