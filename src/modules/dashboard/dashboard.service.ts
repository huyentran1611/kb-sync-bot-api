import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { Env } from '../../config/env.js';
import { ArticlesService, type ArticleStats } from '../articles/articles.service.js';
import { SyncJob } from '../sync/sync-job.entity.js';

export interface DashboardStats {
  /** Total tracked articles and how the latest run classified them. */
  articles: ArticleStats;
  /** Latest sync job (any status) or null if none has run. */
  lastSync: SyncJob | null;
  /** Latest DASHBOARD_RECENT_SYNCS sync jobs, newest first. */
  recentSyncs: SyncJob[];
}

@Injectable()
export class DashboardService {
  constructor(
    private readonly articles: ArticlesService,
    private readonly config: ConfigService<Env, true>,
    @InjectRepository(SyncJob) private readonly jobs: Repository<SyncJob>,
  ) {}

  async stats(): Promise<DashboardStats> {
    const [articles, recentSyncs] = await Promise.all([
      this.articles.stats(),
      this.jobs.find({ order: { startedAt: 'DESC' }, take: this.config.get('DASHBOARD_RECENT_SYNCS', { infer: true }) }),
    ]);
    return { articles, lastSync: recentSyncs[0] ?? null, recentSyncs };
  }
}
