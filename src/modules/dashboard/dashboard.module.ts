import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ArticlesModule } from '../articles/articles.module.js';
import { SyncJob } from '../sync/sync-job.entity.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';

@Module({
  imports: [ArticlesModule, TypeOrmModule.forFeature([SyncJob])],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
