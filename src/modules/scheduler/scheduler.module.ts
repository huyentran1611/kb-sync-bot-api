import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { SyncModule } from '../sync/sync.module.js';
import { SyncSchedulerService } from './scheduler.service.js';

@Module({
  imports: [ScheduleModule.forRoot(), SyncModule],
  providers: [SyncSchedulerService],
})
export class SchedulerModule {}
