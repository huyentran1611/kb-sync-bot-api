import { NotFoundException } from '@nestjs/common';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataSource, Repository } from 'typeorm';
import { createTestDataSource } from '../../../test/support/test-db.js';
import { Article, ArticleStatus } from './article.entity.js';
import { ListArticlesQuery } from './articles.dto.js';
import { ArticlesService, escapeLike } from './articles.service.js';

const query = (over: Partial<ListArticlesQuery> = {}): ListArticlesQuery =>
  Object.assign(new ListArticlesQuery(), over);

describe('ArticlesService', () => {
  let ds: DataSource;
  let repo: Repository<Article>;
  let storage: string;
  let svc: ArticlesService;

  const seed = (n: number, over: Partial<Article> = {}) =>
    repo.save(
      repo.create({
        externalId: String(n),
        title: `Article ${n}`,
        slug: `article-${n}`,
        url: `https://support.optisigns.com/hc/en-us/articles/${n}`,
        markdownPath: `article-${n}.md`,
        contentHash: 'h',
        vectorFileId: `file-${n}`,
        status: ArticleStatus.Unchanged,
        lastCrawledAt: new Date(2026, 11, n),
        lastSyncedAt: new Date(2026, 11, n),
        ...over,
      }),
    );

  beforeEach(async () => {
    ds = await createTestDataSource();
    repo = ds.getRepository(Article);
    storage = mkdtempSync(join(tmpdir(), 'optibot-articles-'));
    svc = new ArticlesService(repo, { get: () => storage } as never);
  });
  afterEach(async () => {
    await ds.destroy();
    rmSync(storage, { recursive: true, force: true });
  });

  it('lists newest-crawled first with pagination metadata', async () => {
    for (let i = 1; i <= 5; i++) await seed(i);
    const page1 = await svc.list(query({ page: 1, limit: 2 }));
    expect(page1.items.map((a) => a.externalId)).toEqual(['5', '4']);
    expect([page1.total, page1.page, page1.limit]).toEqual([5, 1, 2]);
    const page3 = await svc.list(query({ page: 3, limit: 2 }));
    expect(page3.items.map((a) => a.externalId)).toEqual(['1']);
  });

  it('searches title and URL, case-insensitively', async () => {
    await seed(1, { title: 'How to add a YouTube video' });
    await seed(2, { title: 'Create a playlist' });
    await seed(3, { title: 'Other', url: 'https://support.optisigns.com/hc/en-us/articles/3-youtube-tips' });
    const res = await svc.list(query({ search: 'YOUTUBE' }));
    expect(res.items.map((a) => a.externalId).sort()).toEqual(['1', '3']);
    expect(res.total).toBe(2);
  });

  it('escapes LIKE wildcards in user input', () => {
    // matched literally by PostgreSQL (pg-mem does not implement backslash escapes, so test the helper)
    expect(escapeLike('100%')).toBe('100\\%');
    expect(escapeLike('a_b')).toBe('a\\_b');
    expect(escapeLike('back\\slash')).toBe('back\\\\slash');
    expect(escapeLike('plain')).toBe('plain');
  });

  it('filters by status', async () => {
    await seed(1, { status: ArticleStatus.New });
    await seed(2, { status: ArticleStatus.Updated });
    await seed(3);
    const res = await svc.list(query({ status: ArticleStatus.Updated }));
    expect(res.items.map((a) => a.externalId)).toEqual(['2']);
  });

  it('computes statistics', async () => {
    await seed(1, { status: ArticleStatus.New });
    await seed(2, { status: ArticleStatus.New });
    await seed(3, { status: ArticleStatus.Updated });
    await seed(4);
    await seed(5, { vectorFileId: null });
    expect(await svc.stats()).toEqual({ total: 5, new: 2, updated: 1, unchanged: 2, synced: 4 });
  });

  it('returns zeros when there are no articles', async () => {
    expect(await svc.stats()).toEqual({ total: 0, new: 0, updated: 0, unchanged: 0, synced: 0 });
  });

  it('returns article details including the Markdown content', async () => {
    const a = await seed(1);
    writeFileSync(join(storage, 'article-1.md'), '# Article 1\n');
    const detail = await svc.findOne(a.id);
    expect(detail.title).toBe('Article 1');
    expect(detail.content).toBe('# Article 1\n');
  });

  it('returns null content when the file is gone, and 404 for unknown ids', async () => {
    const a = await seed(1);
    expect((await svc.findOne(a.id)).content).toBeNull();
    await expect(svc.findOne('00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFoundException);
  });
});
