import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from '../config/env.js';
import { DatabaseModule } from '../database/database.module.js';
import { SyncModule } from '../modules/sync/sync.module.js';

/** Minimal module graph for one-shot jobs: no HTTP routes, no scheduler. */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv }), DatabaseModule, SyncModule],
})
export class CliModule {}
