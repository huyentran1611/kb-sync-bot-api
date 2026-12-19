import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HealthController } from './common/health.controller.js';
import { validateEnv } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { ArticlesModule } from './modules/articles/articles.module.js';
import { ChatModule } from './modules/chat/chat.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { SchedulerModule } from './modules/scheduler/scheduler.module.js';
import { SyncModule } from './modules/sync/sync.module.js';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv }), DatabaseModule, ArticlesModule, SyncModule, ChatModule, DashboardModule, SchedulerModule],
  controllers: [HealthController],
})
export class AppModule {}
