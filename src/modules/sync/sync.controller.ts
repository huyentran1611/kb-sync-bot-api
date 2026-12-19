import { Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdminGuard } from '../../common/admin.guard.js';
import { PaginationQuery, paginated, skipOf, type Paginated } from '../../common/pagination.js';
import { SyncJob, SyncStatus, SyncTrigger } from './sync-job.entity.js';
import { SyncService } from './sync.service.js';

@Controller('sync')
@UseGuards(AdminGuard)
export class SyncController {
  constructor(
    private readonly sync: SyncService,
    @InjectRepository(SyncJob) private readonly jobs: Repository<SyncJob>,
  ) {}

  @Get('history')
  async history(@Query() query: PaginationQuery): Promise<Paginated<SyncJob>> {
    const [items, total] = await this.jobs.findAndCount({
      order: { startedAt: 'DESC' },
      skip: skipOf(query),
      take: query.limit,
    });
    return paginated(items, total, query.page, query.limit);
  }

  /** Latest synchronization job (or null when none has run yet). */
  @Get('status')
  async status(): Promise<{ running: boolean; job: SyncJob | null }> {
    const job = await this.jobs.findOne({ where: {}, order: { startedAt: 'DESC' } });
    return { running: job?.status === SyncStatus.Running, job };
  }

  /** Starts a synchronization in the background; poll GET /sync/status for progress. */
  @Post('trigger')
  @HttpCode(202)
  trigger(): Promise<SyncJob> {
    return this.sync.trigger(SyncTrigger.Manual);
  }
}
