import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import type { Env } from '../../config/env.js';
import { SyncTrigger } from '../sync/sync-job.entity.js';
import { SyncService } from '../sync/sync.service.js';

const JOB_NAME = 'daily-sync';

/** Runs the documentation sync on SCRAPER_DAILY_CRON while the app is up, unless SCRAPER_CRON_ENABLED=false. */
@Injectable()
export class SyncSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SyncSchedulerService.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly registry: SchedulerRegistry,
    private readonly sync: SyncService,
  ) {}

  onModuleInit(): void {
    if (!this.config.get('SCRAPER_CRON_ENABLED', { infer: true })) {
      this.logger.log('Scheduled sync disabled (SCRAPER_CRON_ENABLED=false)');
      return;
    }
    const expression = this.config.get('SCRAPER_DAILY_CRON', { infer: true });
    const timeZone = this.config.get('SCRAPER_TIMEZONE', { infer: true });

    const job = new CronJob(expression, () => void this.tick(), null, false, timeZone);
    this.registry.addCronJob(JOB_NAME, job);
    job.start();
    this.logger.log(`Scheduled sync "${expression}" (${timeZone}); next run ${job.nextDate().toISO()}`);
  }

  onModuleDestroy(): void {
    if (this.registry.doesExist('cron', JOB_NAME)) {
      this.registry.getCronJob(JOB_NAME).stop();
    }
  }

  /** One scheduled run. A sync that fails or is refused (another one running) is logged, never thrown, so the schedule keeps going. */
  async tick(): Promise<void> {
    this.logger.log('Scheduled sync started');
    try {
      const job = await this.sync.runNow(SyncTrigger.Cron);
      this.logger.log(`Scheduled sync finished with status ${job.status}`);
    } catch (err) {
      this.logger.error(`Scheduled sync did not run: ${err instanceof Error ? err.message : err}`);
    }
  }
}
