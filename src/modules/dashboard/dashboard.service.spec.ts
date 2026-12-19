import type { DataSource, Repository } from 'typeorm';
import { createTestDataSource } from '../../../test/support/test-db.js';
import { Article, ArticleStatus } from '../articles/article.entity.js';
import { ArticlesService } from '../articles/articles.service.js';
import { SyncJob, SyncStatus, SyncTrigger } from '../sync/sync-job.entity.js';
import { DashboardService } from './dashboard.service.js';

describe('DashboardService', () => {
  let ds: DataSource;
  let jobs: Repository<SyncJob>;
  let svc: DashboardService;

  const job = (minutesAgo: number, over: Partial<SyncJob> = {}) =>
    jobs.save(jobs.create({ status: SyncStatus.Success, trigger: SyncTrigger.Cron, startedAt: new Date(Date.now() - minutesAgo * 60_000), ...over }));

  beforeEach(async () => {
    ds = await createTestDataSource();
    jobs = ds.getRepository(SyncJob);
    const config = { get: (k: string) => ({ DASHBOARD_RECENT_SYNCS: 3, ARTICLES_STORAGE_PATH: '.' })[k] };
    svc = new DashboardService(new ArticlesService(ds.getRepository(Article), config as never), config as never, jobs);
  });
  afterEach(() => ds.destroy());

  it('is empty before the first sync', async () => {
    expect(await svc.stats()).toEqual({
      articles: { total: 0, new: 0, updated: 0, unchanged: 0, synced: 0 },
      lastSync: null,
      recentSyncs: [],
    });
  });

  it('lists the newest syncs first and stops at the configured number', async () => {
    const ids: string[] = [];
    for (const minutes of [40, 30, 20, 10]) ids.push((await job(minutes)).id);
    const { recentSyncs, lastSync } = await svc.stats();
    expect(recentSyncs.map((j) => j.id)).toEqual([ids[3], ids[2], ids[1]]);
    expect(lastSync?.id).toBe(ids[3]);
  });

  it('reports the latest job whatever its status', async () => {
    await job(10);
    const failed = await job(1, { status: SyncStatus.Failed, errorMessage: 'site down' });
    expect((await svc.stats()).lastSync).toMatchObject({ id: failed.id, status: 'failed', errorMessage: 'site down' });
  });

  it('includes article statistics', async () => {
    const repo = ds.getRepository(Article);
    await repo.save(
      repo.create({
        externalId: '1', title: 'A', slug: 'a', url: 'https://x/1', markdownPath: 'a.md', contentHash: 'h',
        vectorFileId: 'file-1', status: ArticleStatus.New, lastCrawledAt: new Date(),
      }),
    );
    expect((await svc.stats()).articles).toEqual({ total: 1, new: 1, updated: 0, unchanged: 0, synced: 1 });
  });
});
