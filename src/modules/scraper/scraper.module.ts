import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import type { Env } from '../../config/env.js';
import { SCRAPER_HTTP, ScraperService } from './scraper.service.js';

@Module({
  providers: [
    {
      provide: SCRAPER_HTTP,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        axios.create({
          baseURL: config.get('SCRAPER_BASE_URL', { infer: true }),
          timeout: config.get('SCRAPER_TIMEOUT_MS', { infer: true }),
          headers: { 'User-Agent': config.get('SCRAPER_USER_AGENT', { infer: true }), Accept: 'application/json' },
        }),
    },
    ScraperService,
  ],
  exports: [ScraperService],
})
export class ScraperModule {}
