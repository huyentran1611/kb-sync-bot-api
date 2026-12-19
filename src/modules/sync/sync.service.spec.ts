import { ConflictException } from '@nestjs/common';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataSource, Repository } from 'typeorm';
import '../../../test/support/quiet-logs.js';
import { createTestDataSource } from '../../../test/support/test-db.js';
import { Article, ArticleStatus } from '../articles/article.entity.js';
import { MarkdownService } from '../markdown/markdown.service.js';
import type { ScrapedArticle } from '../scraper/scraper.service.js';
import type { RemoveResult, UploadFile, UploadResult } from '../vector-store/vector-store.service.js';
import { SyncJob, SyncStatus, SyncTrigger } from './sync-job.entity.js';
import { SyncService } from './sync.service.js';

const scraped = (id: number, over: Partial<ScrapedArticle> = {}): ScrapedArticle => ({
  externalId: String(id),
  title: `Article ${id}`,
  url: `https://support.optisigns.com/hc/en-us/articles/${id}`,
  html: `<p>Content ${id}</p>`,
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});

const STALE_MS = 2 * 60 * 60 * 1000;

describe('SyncService', () => {
  let ds: DataSource;
  let storage: string;
  let articles: Repository<Article>;
  let jobs: Repository<SyncJob>;
  let crawl: ScrapedArticle[];
  let uploads: UploadFile[][];
  let failNames: Set<string>;
  let fileCounter: number;
  let vectorStore: { upload: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
  let settings: Record<string, unknown>;
  let failRemoval: Set<string>;
  let config: { get: (key: string) => unknown };
  let sync: SyncService;

  beforeEach(async () => {
    ds = await createTestDataSource();
    storage = mkdtempSync(join(tmpdir(), 'optibot-sync-'));
    articles = ds.getRepository(Article);
    jobs = ds.getRepository(SyncJob);
    crawl = [];
    uploads = [];
    failNames = new Set();
    failRemoval = new Set();
    fileCounter = 0;
    vectorStore = {
      upload: vi.fn(async (files: UploadFile[]): Promise<UploadResult[]> => {
        uploads.push(files);
        return files.map((f) =>
          failNames.has(f.name)
            ? { path: f.path, name: f.name, status: 'failed', fileId: null, usageBytes: null, estimatedChunks: null, error: 'boom' }
            : { path: f.path, name: f.name, status: 'uploaded', fileId: `file-${++fileCounter}`, usageBytes: 2048, estimatedChunks: 1, error: null },
        );
      }),
      remove: vi.fn(async (ids: string[]): Promise<RemoveResult[]> =>
        ids.map((fileId) => (failRemoval.has(fileId) ? { fileId, status: 'failed', error: 'denied' } : { fileId, status: 'removed', error: null })),
      ),
    };
    settings = { ARTICLES_STORAGE_PATH: storage, SYNC_STALE_JOB_MS: STALE_MS };
    config = { get: (k: string) => settings[k] };
    sync = new SyncService(
      config as never,
      { fetchArticles: async () => crawl } as never,
      new MarkdownService(),
      vectorStore as never,
      articles,
      jobs,
    );
  });

  afterEach(async () => {
    await ds.destroy();
    rmSync(storage, { recursive: true, force: true });
  });

  it('first run: adds every article, writes the Markdown files and uploads them', async () => {
    crawl = [scraped(1), scraped(2), scraped(3)];
    const job = await sync.runNow(SyncTrigger.Manual);

    expect(job.status).toBe(SyncStatus.Success);
    expect([job.totalArticles, job.addedCount, job.updatedCount, job.skippedCount]).toEqual([3, 3, 0, 0]);
    expect(job.errorMessage).toBeNull();
    expect(job.completedAt).toBeInstanceOf(Date);

    const rows = await articles.find({ order: { externalId: 'ASC' } });
    expect(rows.map((r) => [r.slug, r.status, r.vectorFileId])).toEqual([
      ['article-1', 'new', 'file-1'],
      ['article-2', 'new', 'file-2'],
      ['article-3', 'new', 'file-3'],
    ]);
    expect(rows[0].lastSyncedAt).toBeInstanceOf(Date);

    const md = readFileSync(join(storage, 'article-1.md'), 'utf8');
    expect(md).toBe('# Article 1\n\nArticle URL: https://support.optisigns.com/hc/en-us/articles/1\n\nContent 1\n');
    expect(rows[0].contentHash).toBe(new MarkdownService().hash(md));
    expect(rows[0].markdownPath).toBe('article-1.md');

    expect(uploads).toHaveLength(1);
    expect(uploads[0].map((f) => f.name)).toEqual(['article-1.md', 'article-2.md', 'article-3.md']);
    expect(uploads[0][0].replaceFileId).toBeNull();
    expect(uploads[0][0].attributes).toEqual({ url: 'https://support.optisigns.com/hc/en-us/articles/1', title: 'Article 1' });
  });

  it('second run with nothing changed: skips everything and uploads nothing', async () => {
    crawl = [scraped(1), scraped(2)];
    await sync.runNow(SyncTrigger.Manual);
    uploads.length = 0;

    const job = await sync.runNow(SyncTrigger.Cron);
    expect(job.status).toBe(SyncStatus.Success);
    expect([job.totalArticles, job.addedCount, job.updatedCount, job.skippedCount]).toEqual([2, 0, 0, 2]);
    expect(uploads).toHaveLength(0);
    expect((await articles.find()).every((a) => a.status === ArticleStatus.Unchanged)).toBe(true);
  });

  it('detects new and updated articles, replacing the old vector-store file', async () => {
    crawl = [scraped(1), scraped(2)];
    await sync.runNow(SyncTrigger.Manual);
    uploads.length = 0;

    crawl = [scraped(1), scraped(2, { html: '<p>Edited</p>' }), scraped(3)];
    const job = await sync.runNow(SyncTrigger.Manual);

    expect([job.totalArticles, job.addedCount, job.updatedCount, job.skippedCount]).toEqual([3, 1, 1, 1]);
    expect(uploads[0].map((f) => [f.name, f.replaceFileId])).toEqual([
      ['article-2.md', 'file-2'],
      ['article-3.md', null],
    ]);
    const byId = Object.fromEntries((await articles.find()).map((a) => [a.externalId, a]));
    expect(byId['1'].status).toBe(ArticleStatus.Unchanged);
    expect(byId['2'].status).toBe(ArticleStatus.Updated);
    expect(byId['2'].vectorFileId).toBe('file-3');
    expect(byId['3'].status).toBe(ArticleStatus.New);
    expect(readFileSync(join(storage, 'article-2.md'), 'utf8')).toContain('Edited');
  });

  it('keeps the article slug (and file) stable when the title changes', async () => {
    crawl = [scraped(1)];
    await sync.runNow(SyncTrigger.Manual);
    crawl = [scraped(1, { title: 'A Brand New Title' })];
    await sync.runNow(SyncTrigger.Manual);

    const [row] = await articles.find();
    expect(row.slug).toBe('article-1');
    expect(row.title).toBe('A Brand New Title');
    expect(row.status).toBe(ArticleStatus.Updated);
  });

  it('gives articles with identical titles distinct slugs', async () => {
    crawl = [scraped(1, { title: 'Same' }), scraped(2, { title: 'Same' })];
    await sync.runNow(SyncTrigger.Manual);
    expect((await articles.find({ order: { externalId: 'ASC' } })).map((a) => a.slug)).toEqual(['same', 'same-2']);
  });

  it('a failed upload is reported, not stored, and retried on the next run', async () => {
    crawl = [scraped(1), scraped(2)];
    failNames.add('article-2.md');
    const job = await sync.runNow(SyncTrigger.Manual);

    expect(job.status).toBe(SyncStatus.Failed);
    expect(job.addedCount).toBe(1);
    expect(job.errorMessage).toMatch(/articles\/2: upload failed \(boom\)/);
    expect((await articles.find()).map((a) => a.externalId)).toEqual(['1']);

    failNames.clear();
    const retry = await sync.runNow(SyncTrigger.Manual);
    expect(retry.status).toBe(SyncStatus.Success);
    expect([retry.addedCount, retry.skippedCount]).toEqual([1, 1]);
  });

  it('a failed re-upload keeps the previous version and is retried', async () => {
    crawl = [scraped(1)];
    await sync.runNow(SyncTrigger.Manual);
    const before = await articles.findOneByOrFail({ externalId: '1' });

    crawl = [scraped(1, { html: '<p>v2</p>' })];
    failNames.add('article-1.md');
    const job = await sync.runNow(SyncTrigger.Manual);
    expect(job.status).toBe(SyncStatus.Failed);
    const after = await articles.findOneByOrFail({ externalId: '1' });
    expect([after.contentHash, after.vectorFileId]).toEqual([before.contentHash, before.vectorFileId]);

    failNames.clear();
    expect((await sync.runNow(SyncTrigger.Manual)).updatedCount).toBe(1);
  });

  it('marks the job failed and stores nothing when the upload script cannot run', async () => {
    vectorStore.upload.mockRejectedValueOnce(new Error('Could not start upload script ("python3" not found)'));
    crawl = [scraped(1)];
    const job = await sync.runNow(SyncTrigger.Manual);
    expect(job.status).toBe(SyncStatus.Failed);
    expect(job.errorMessage).toMatch(/Could not start upload script/);
    expect(await articles.count()).toBe(0);

    // the next run starts over cleanly and succeeds
    const retry = await sync.runNow(SyncTrigger.Manual);
    expect([retry.status, retry.addedCount]).toEqual([SyncStatus.Success, 1]);
  });

  it('marks the job failed when crawling fails', async () => {
    sync = new SyncService(
      config as never,
      { fetchArticles: async () => { throw new Error('site down'); } } as never,
      new MarkdownService(),
      vectorStore as never,
      articles,
      jobs,
    );
    const job = await sync.runNow(SyncTrigger.Manual);
    expect(job.status).toBe(SyncStatus.Failed);
    expect(job.errorMessage).toBe('site down');
  });

  it('one article that cannot be converted does not stop the others', async () => {
    const markdown = new MarkdownService();
    const original = markdown.toDocument.bind(markdown);
    vi.spyOn(markdown, 'toDocument').mockImplementation((i) => {
      if (i.title === 'Article 2') throw new Error('bad html');
      return original(i);
    });
    sync = new SyncService(config as never, { fetchArticles: async () => crawl } as never, markdown, vectorStore as never, articles, jobs);
    crawl = [scraped(1), scraped(2), scraped(3)];

    const job = await sync.runNow(SyncTrigger.Manual);
    expect(job.status).toBe(SyncStatus.Failed);
    expect(job.addedCount).toBe(2);
    expect(job.totalArticles).toBe(3);
    expect(job.errorMessage).toMatch(/articles\/2: bad html/);
  });

  it('refuses to start while another sync is running, but ignores stale jobs', async () => {
    await jobs.save(jobs.create({ status: SyncStatus.Running, trigger: SyncTrigger.Cron, startedAt: new Date() }));
    await expect(sync.runNow(SyncTrigger.Manual)).rejects.toBeInstanceOf(ConflictException);

    const running = await jobs.findOneByOrFail({ status: SyncStatus.Running });
    await jobs.update({ id: running.id }, { startedAt: new Date(Date.now() - STALE_MS - 60_000) });
    crawl = [];
    const job = await sync.runNow(SyncTrigger.Manual);
    expect(job.status).toBe(SyncStatus.Success);
    expect((await jobs.find({ where: { status: SyncStatus.Failed } })).map((j) => j.errorMessage)).toEqual([
      expect.stringMatching(/Interrupted/),
    ]);
  });

  it('trigger() returns the running job immediately and finishes in the background', async () => {
    crawl = [scraped(1)];
    const started = await sync.trigger();
    expect(started.status).toBe(SyncStatus.Running);
    expect(started.trigger).toBe(SyncTrigger.Manual);

    await vi.waitFor(async () => {
      expect((await jobs.findOneByOrFail({ id: started.id })).status).toBe(SyncStatus.Success);
    });
    expect((await jobs.findOneByOrFail({ id: started.id })).addedCount).toBe(1);
  });

  it('dry run writes the Markdown files and classifies, but uploads and stores nothing', async () => {
    crawl = [scraped(1), scraped(2)];
    const summary = await sync.dryRun();
    expect(summary).toMatchObject({ total: 2, added: 2, updated: 0, skipped: 0 });
    expect(existsSync(join(storage, 'article-1.md'))).toBe(true);
    expect(uploads).toHaveLength(0);
    expect(await articles.count()).toBe(0);
    expect(await jobs.count()).toBe(0);
  });

  describe('articles that are gone from the support site', () => {
    beforeEach(async () => {
      crawl = [scraped(1), scraped(2), scraped(3)];
      await sync.runNow(SyncTrigger.Manual);
    });

    it('removes them from the vector store, the storage folder and the database when SYNC_REMOVE_DELETED is on', async () => {
      settings.SYNC_REMOVE_DELETED = true;
      crawl = [scraped(1), scraped(2)];
      const job = await sync.runNow(SyncTrigger.Cron);

      expect(job.status).toBe(SyncStatus.Success);
      expect([job.totalArticles, job.addedCount, job.updatedCount, job.skippedCount, job.removedCount]).toEqual([2, 0, 0, 2, 1]);
      expect(vectorStore.remove).toHaveBeenCalledWith(['file-3']);
      expect((await articles.find({ order: { externalId: 'ASC' } })).map((a) => a.externalId)).toEqual(['1', '2']);
      expect(existsSync(join(storage, 'article-3.md'))).toBe(false);
      expect(existsSync(join(storage, 'article-1.md'))).toBe(true);
    });

    it('keeps them when SYNC_REMOVE_DELETED is off', async () => {
      settings.SYNC_REMOVE_DELETED = false;
      crawl = [scraped(1), scraped(2)];
      const job = await sync.runNow(SyncTrigger.Cron);
      expect(job.removedCount).toBe(0);
      expect(vectorStore.remove).not.toHaveBeenCalled();
      expect(await articles.count()).toBe(3);
    });

    it('removes nothing when the crawl comes back empty', async () => {
      settings.SYNC_REMOVE_DELETED = true;
      crawl = [];
      const job = await sync.runNow(SyncTrigger.Cron);
      expect(job.status).toBe(SyncStatus.Success);
      expect(job.removedCount).toBe(0);
      expect(await articles.count()).toBe(3);
    });

    it('keeps the article and fails the job when the vector store refuses, then retries on the next run', async () => {
      settings.SYNC_REMOVE_DELETED = true;
      crawl = [scraped(1), scraped(2)];
      failRemoval.add('file-3');
      const job = await sync.runNow(SyncTrigger.Cron);
      expect(job.status).toBe(SyncStatus.Failed);
      expect(job.errorMessage).toMatch(/articles\/3: could not be removed from the vector store \(denied\)/);
      expect(job.removedCount).toBe(0);
      expect(await articles.count()).toBe(3);

      failRemoval.clear();
      const retry = await sync.runNow(SyncTrigger.Cron);
      expect([retry.status, retry.removedCount]).toEqual([SyncStatus.Success, 1]);
      expect(await articles.count()).toBe(2);
    });

    it('does not ask the vector store anything for an article that was never uploaded', async () => {
      settings.SYNC_REMOVE_DELETED = true;
      await articles.update({ externalId: '3' }, { vectorFileId: null });
      crawl = [scraped(1), scraped(2)];
      const job = await sync.runNow(SyncTrigger.Cron);
      expect(job.removedCount).toBe(1);
      expect(vectorStore.remove).toHaveBeenCalledWith([]);
    });

    it('a dry run reports what would be removed and removes nothing', async () => {
      settings.SYNC_REMOVE_DELETED = true;
      crawl = [scraped(1), scraped(2)];
      expect(await sync.dryRun()).toMatchObject({ total: 2, removed: 1 });
      expect(vectorStore.remove).not.toHaveBeenCalled();
      expect(await articles.count()).toBe(3);
    });
  });

  it('re-creates a missing Markdown file for an unchanged article', async () => {
    crawl = [scraped(1)];
    await sync.runNow(SyncTrigger.Manual);
    rmSync(join(storage, 'article-1.md'));
    const job = await sync.runNow(SyncTrigger.Manual);
    expect(job.skippedCount).toBe(1);
    expect(existsSync(join(storage, 'article-1.md'))).toBe(true);
  });
});
