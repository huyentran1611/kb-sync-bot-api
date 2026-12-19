import type { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import './support/quiet-logs.js';
import { configureApp } from '../src/app.setup.js';
import { HealthController } from '../src/common/health.controller.js';
import { validateEnv } from '../src/config/env.js';
import { ArticlesModule } from '../src/modules/articles/articles.module.js';
import { DashboardModule } from '../src/modules/dashboard/dashboard.module.js';
import { ScraperService, type ScrapedArticle } from '../src/modules/scraper/scraper.service.js';
import { SyncModule } from '../src/modules/sync/sync.module.js';
import { VectorStoreService, type UploadFile } from '../src/modules/vector-store/vector-store.service.js';
import { createTestDataSource } from './support/test-db.js';
import { testEnv } from './support/test-env.js';

const API = '/api/v1';
const article = (id: number, html = `<p>Content ${id}</p>`): ScrapedArticle => ({
  externalId: String(id),
  title: id === 1 ? 'Add YouTube Video' : `Article ${id}`,
  url: `https://support.optisigns.com/hc/en-us/articles/${id}`,
  html,
  updatedAt: '2026-12-01T00:00:00Z',
});

describe('Articles, Sync and Dashboard API (e2e)', () => {
  let app: INestApplication;
  let storage: string;
  let crawl: ScrapedArticle[];
  let gate: Promise<void> | null;
  let fileCounter: number;
  const http = () => request(app.getHttpServer());

  async function waitForIdle() {
    await vi.waitFor(async () => {
      const { body } = await http().get(`${API}/sync/status`);
      expect(body.running).toBe(false);
      expect(body.job).not.toBeNull();
    });
    return (await http().get(`${API}/sync/status`)).body.job;
  }

  beforeEach(async () => {
    storage = mkdtempSync(join(tmpdir(), 'optibot-e2e-'));
    crawl = [article(1), article(2), article(3)];
    gate = null;
    fileCounter = 0;

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          validate: () => validateEnv(testEnv({ ARTICLES_STORAGE_PATH: storage, DASHBOARD_RECENT_SYNCS: '2' })),
        }),
        TypeOrmModule.forRootAsync({
          useFactory: () => ({ type: 'postgres' as const }),
          dataSourceFactory: async () => createTestDataSource(),
        }),
        ArticlesModule,
        SyncModule,
        DashboardModule,
      ],
      controllers: [HealthController],
    })
      .overrideProvider(ScraperService)
      .useValue({
        fetchArticles: async () => {
          await gate;
          return crawl;
        },
      })
      .overrideProvider(VectorStoreService)
      .useValue({
        upload: async (files: UploadFile[]) =>
          files.map((f) => ({ path: f.path, name: f.name, status: 'uploaded', fileId: `file-${++fileCounter}`, usageBytes: 10, estimatedChunks: 1, error: null })),
      })
      .compile();

    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    rmSync(storage, { recursive: true, force: true });
  });

  describe('synchronization', () => {
    it('is idle before the first run', async () => {
      await http().get(`${API}/sync/status`).expect(200, { running: false, job: null });
      const { body } = await http().get(`${API}/sync/history`).expect(200);
      expect(body).toEqual({ items: [], total: 0, page: 1, limit: 20 });
    });

    it('POST /sync/trigger starts a job (202) and the result shows up in status and history', async () => {
      const res = await http().post(`${API}/sync/trigger`).expect(202);
      expect(res.body).toMatchObject({ status: 'running', trigger: 'manual' });

      const job = await waitForIdle();
      expect(job).toMatchObject({ id: res.body.id, status: 'success', totalArticles: 3, addedCount: 3, updatedCount: 0, skippedCount: 0 });

      const history = await http().get(`${API}/sync/history`).expect(200);
      expect(history.body.total).toBe(1);
      expect(history.body.items[0].id).toBe(res.body.id);
    });

    it('rejects a second trigger while one is running (409), then allows it', async () => {
      let release!: () => void;
      gate = new Promise<void>((r) => (release = r));
      await http().post(`${API}/sync/trigger`).expect(202);
      await http().post(`${API}/sync/trigger`).expect(409);
      expect((await http().get(`${API}/sync/status`)).body.running).toBe(true);

      release();
      await waitForIdle();
      await http().post(`${API}/sync/trigger`).expect(202);
      const job = await waitForIdle();
      expect(job).toMatchObject({ status: 'success', addedCount: 0, skippedCount: 3 });
    });

    it('records added / updated / skipped across runs', async () => {
      await http().post(`${API}/sync/trigger`).expect(202);
      await waitForIdle();
      crawl = [article(1), article(2, '<p>Edited</p>'), article(3), article(4)];
      await http().post(`${API}/sync/trigger`).expect(202);
      const job = await waitForIdle();
      expect(job).toMatchObject({ totalArticles: 4, addedCount: 1, updatedCount: 1, skippedCount: 2 });

      const history = await http().get(`${API}/sync/history?limit=1&page=2`).expect(200);
      expect(history.body).toMatchObject({ total: 2, page: 2, limit: 1 });
      expect(history.body.items[0]).toMatchObject({ addedCount: 3 });
    });

    it('validates pagination', async () => {
      await http().get(`${API}/sync/history?limit=0`).expect(400);
      await http().get(`${API}/sync/history?page=abc`).expect(400);
    });
  });

  describe('articles', () => {
    beforeEach(async () => {
      await http().post(`${API}/sync/trigger`).expect(202);
      await waitForIdle();
    });

    it('GET /articles lists, searches, filters and paginates', async () => {
      const all = await http().get(`${API}/articles`).expect(200);
      expect(all.body).toMatchObject({ total: 3, page: 1, limit: 20 });
      expect(all.body.items[0]).toMatchObject({ status: 'new', vectorFileId: expect.stringMatching(/^file-/) });

      const found = await http().get(`${API}/articles?search=youtube`).expect(200);
      expect(found.body.items.map((a: { title: string }) => a.title)).toEqual(['Add YouTube Video']);

      expect((await http().get(`${API}/articles?status=updated`).expect(200)).body.total).toBe(0);
      expect((await http().get(`${API}/articles?limit=2&page=2`).expect(200)).body.items).toHaveLength(1);
    });

    it('rejects invalid query parameters', async () => {
      await http().get(`${API}/articles?limit=1000`).expect(400);
      await http().get(`${API}/articles?status=bogus`).expect(400);
    });

    it('GET /articles/stats (not captured by :id)', async () => {
      await http().get(`${API}/articles/stats`).expect(200, { total: 3, new: 3, updated: 0, unchanged: 0, synced: 3 });
    });

    it('GET /articles/:id returns details with the Markdown, 404 / 400 otherwise', async () => {
      const { body } = await http().get(`${API}/articles?search=youtube`);
      const detail = await http().get(`${API}/articles/${body.items[0].id}`).expect(200);
      expect(detail.body.content).toBe(
        '# Add YouTube Video\n\nArticle URL: https://support.optisigns.com/hc/en-us/articles/1\n\nContent 1\n',
      );
      await http().get(`${API}/articles/00000000-0000-4000-8000-000000000000`).expect(404);
      await http().get(`${API}/articles/not-a-uuid`).expect(400);
    });
  });

  it('GET /dashboard/stats summarizes articles and the latest DASHBOARD_RECENT_SYNCS syncs', async () => {
    const empty = await http().get(`${API}/dashboard/stats`).expect(200);
    expect(empty.body).toEqual({ articles: { total: 0, new: 0, updated: 0, unchanged: 0, synced: 0 }, lastSync: null, recentSyncs: [] });

    for (let i = 0; i < 3; i++) {
      await http().post(`${API}/sync/trigger`).expect(202);
      await waitForIdle();
    }
    const { body } = await http().get(`${API}/dashboard/stats`).expect(200);
    expect(body.articles).toMatchObject({ total: 3 });
    expect(body.lastSync).toMatchObject({ status: 'success', addedCount: 0, skippedCount: 3 });
    expect(body.recentSyncs).toHaveLength(2); // limited to the configured 2, newest first
    expect(body.recentSyncs[0].id).toBe(body.lastSync.id);
  });
});
