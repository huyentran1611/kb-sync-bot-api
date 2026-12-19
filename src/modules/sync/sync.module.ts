import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Article } from '../articles/article.entity.js';
import { MarkdownModule } from '../markdown/markdown.module.js';
import { ScraperModule } from '../scraper/scraper.module.js';
import { VectorStoreModule } from '../vector-store/vector-store.module.js';
import { SyncController } from './sync.controller.js';
import { SyncJob } from './sync-job.entity.js';
import { SyncService } from './sync.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([Article, SyncJob]), ScraperModule, MarkdownModule, VectorStoreModule],
  controllers: [SyncController],
  providers: [SyncService],
  exports: [SyncService, TypeOrmModule],
})
export class SyncModule {}
