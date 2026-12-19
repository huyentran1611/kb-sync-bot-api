import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { In, Repository } from 'typeorm';
import { slugify } from '../../common/slug.util.js';
import type { Env } from '../../config/env.js';
import { Article, ArticleStatus } from '../articles/article.entity.js';
import { MarkdownService } from '../markdown/markdown.service.js';
import { ScraperService } from '../scraper/scraper.service.js';
import { VectorStoreService, type UploadFile } from '../vector-store/vector-store.service.js';
import { decideAction } from './sync.logic.js';
import { SyncJob, SyncStatus, SyncTrigger } from './sync-job.entity.js';
import type { PreparedArticle, SyncSummary } from './sync.types.js';

const MAX_ERROR_LENGTH = 4000;

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly scraper: ScraperService,
    private readonly markdown: MarkdownService,
    private readonly vectorStore: VectorStoreService,
    @InjectRepository(Article) private readonly articles: Repository<Article>,
    @InjectRepository(SyncJob) private readonly jobs: Repository<SyncJob>,
  ) {}

  /** Run a sync and wait for it to finish (cron + CLI). Never throws for sync failures: inspect job.status. */
  async runNow(trigger: SyncTrigger): Promise<SyncJob> {
    const job = await this.createJob(trigger);
    return this.execute(job);
  }

  /** Start a sync in the background and return the (running) job immediately (manual trigger). */
  async trigger(trigger: SyncTrigger = SyncTrigger.Manual): Promise<SyncJob> {
    const job = await this.createJob(trigger);
    void this.execute(job);
    return job;
  }

  /** Crawl + convert + classify + write Markdown files. No uploads, no database writes. */
  async dryRun(): Promise<SyncSummary> {
    const prepared = await this.prepare();
    const summary = this.summarize(prepared);
    this.logger.log(`Dry run: ${this.formatSummary(summary)} (nothing uploaded)`);
    return summary;
  }

  async findRunning(): Promise<SyncJob | null> {
    const running = await this.jobs.findOne({ where: { status: SyncStatus.Running }, order: { startedAt: 'DESC' } });
    if (!running) return null;
    if (Date.now() - running.startedAt.getTime() > this.config.get('SYNC_STALE_JOB_MS', { infer: true })) {
      this.logger.warn(`Marking stale job ${running.id} as failed`);
      running.status = SyncStatus.Failed;
      running.errorMessage = 'Interrupted: the process stopped before the job finished';
      running.completedAt = new Date();
      await this.jobs.save(running);
      return null;
    }
    return running;
  }

  private async createJob(trigger: SyncTrigger): Promise<SyncJob> {
    const running = await this.findRunning();
    if (running) {
      throw new ConflictException(`A synchronization is already running (job ${running.id})`);
    }
    return this.jobs.save(
      this.jobs.create({ status: SyncStatus.Running, trigger, startedAt: new Date(), errorMessage: null, completedAt: null }),
    );
  }

  private async execute(job: SyncJob): Promise<SyncJob> {
    this.logger.log(`Job ${job.id} started (${job.trigger})`);
    const errors: string[] = [];
    const summary: SyncSummary = { total: 0, added: 0, updated: 0, skipped: 0, failed: 0 };

    try {
      const prepared = await this.prepare(errors);
      summary.total = prepared.length + errors.length;

      const toUpload = prepared.filter((p) => p.action !== ArticleStatus.Unchanged);
      const unchanged = prepared.filter((p) => p.action === ArticleStatus.Unchanged);
      summary.skipped = unchanged.length;
      await this.touchUnchanged(unchanged);

      if (toUpload.length > 0) {
        await this.uploadAndPersist(toUpload, summary, errors);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
      this.logger.error(`Job ${job.id} aborted: ${errors[errors.length - 1]}`);
    }

    job.totalArticles = summary.total;
    job.addedCount = summary.added;
    job.updatedCount = summary.updated;
    job.skippedCount = summary.skipped;
    job.status = errors.length > 0 ? SyncStatus.Failed : SyncStatus.Success;
    job.errorMessage = errors.length > 0 ? errors.join('\n').slice(0, MAX_ERROR_LENGTH) : null;
    job.completedAt = new Date();
    await this.jobs.save(job);

    this.logger.log(`Job ${job.id} finished: status=${job.status} ${this.formatSummary(summary)}`);
    return job;
  }

  /** Scrape, convert, write the Markdown files and decide new/updated/unchanged for each article. */
  private async prepare(errors: string[] = []): Promise<PreparedArticle[]> {
    const scraped = await this.scraper.fetchArticles();
    const storage = resolve(this.config.get('ARTICLES_STORAGE_PATH', { infer: true }));
    await mkdir(storage, { recursive: true });

    const existing = scraped.length
      ? await this.articles.find({ where: { externalId: In(scraped.map((s) => s.externalId)) } })
      : [];
    const byExternalId = new Map(existing.map((a) => [a.externalId, a]));
    const usedSlugs = new Map((await this.articles.find({ select: { slug: true, externalId: true } })).map((a) => [a.slug, a.externalId]));

    const prepared: PreparedArticle[] = [];
    for (const s of scraped) {
      try {
        const known = byExternalId.get(s.externalId);
        const slug = known?.slug ?? this.allocateSlug(s.title, s.externalId, usedSlugs);
        const document = this.markdown.toDocument({ title: s.title, url: s.url, html: s.html });
        const hash = this.markdown.hash(document);
        const action = decideAction(known, hash);
        const filename = `${slug}.md`;

        if (action !== ArticleStatus.Unchanged || !(await exists(join(storage, filename)))) {
          await writeFile(join(storage, filename), document, 'utf8');
        }
        prepared.push({ scraped: s, slug, filename, document, hash, action });
      } catch (err) {
        errors.push(`${s.url}: ${err instanceof Error ? err.message : String(err)}`);
        this.logger.error(`Could not process ${s.url}: ${err instanceof Error ? err.message : err}`);
      }
    }
    this.logger.log(`Prepared ${prepared.length}/${scraped.length} articles in ${storage}`);
    return prepared;
  }

  private allocateSlug(title: string, externalId: string, used: Map<string, string>): string {
    let slug = slugify(title);
    if (used.has(slug) && used.get(slug) !== externalId) slug = `${slug}-${externalId}`;
    used.set(slug, externalId);
    return slug;
  }

  private async touchUnchanged(items: PreparedArticle[]): Promise<void> {
    if (items.length === 0) return;
    await this.articles.update(
      { externalId: In(items.map((i) => i.scraped.externalId)) },
      { status: ArticleStatus.Unchanged, lastCrawledAt: new Date() },
    );
  }

  private async uploadAndPersist(items: PreparedArticle[], summary: SyncSummary, errors: string[]): Promise<void> {
    const storage = resolve(this.config.get('ARTICLES_STORAGE_PATH', { infer: true }));
    const existing = await this.articles.find({ where: { externalId: In(items.map((i) => i.scraped.externalId)) } });
    const byExternalId = new Map(existing.map((a) => [a.externalId, a]));

    const files: UploadFile[] = items.map((i) => ({
      path: join(storage, i.filename),
      name: i.filename,
      replaceFileId: byExternalId.get(i.scraped.externalId)?.vectorFileId ?? null,
      attributes: { url: i.scraped.url, title: i.scraped.title.slice(0, 500) },
    }));

    this.logger.log(`Uploading ${files.length} file(s) to the vector store`);
    const results = await this.vectorStore.upload(files);
    const byName = new Map(results.map((r) => [r.name, r]));

    for (const item of items) {
      const result = byName.get(item.filename);
      if (!result || result.status !== 'uploaded' || !result.fileId) {
        summary.failed++;
        errors.push(`${item.scraped.url}: upload failed${result?.error ? ` (${result.error})` : ''}`);
        continue;
      }
      this.logger.log(
        `${item.action === ArticleStatus.New ? 'Added' : 'Updated'} ${item.filename} -> ${result.fileId} ` +
          `(${result.usageBytes ?? '?'} bytes, ~${result.estimatedChunks ?? '?'} chunks embedded)`,
      );
      const now = new Date();
      const row = byExternalId.get(item.scraped.externalId) ?? this.articles.create({ externalId: item.scraped.externalId });
      Object.assign(row, {
        title: item.scraped.title,
        slug: item.slug,
        url: item.scraped.url,
        markdownPath: item.filename,
        contentHash: item.hash,
        vectorFileId: result.fileId,
        status: item.action,
        lastCrawledAt: now,
        lastSyncedAt: now,
      });
      await this.articles.save(row);
      if (item.action === ArticleStatus.New) summary.added++;
      else summary.updated++;
    }
  }

  private summarize(prepared: PreparedArticle[]): SyncSummary {
    const count = (a: ArticleStatus) => prepared.filter((p) => p.action === a).length;
    return {
      total: prepared.length,
      added: count(ArticleStatus.New),
      updated: count(ArticleStatus.Updated),
      skipped: count(ArticleStatus.Unchanged),
      failed: 0,
    };
  }

  private formatSummary(s: SyncSummary): string {
    return `total=${s.total} added=${s.added} updated=${s.updated} skipped=${s.skipped}${s.failed ? ` failed=${s.failed}` : ''}`;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
