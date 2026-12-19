import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { Env } from '../../config/env.js';

/**
 * At most CHAT_RATE_LIMIT_MAX chat messages per client address in a sliding window of CHAT_RATE_LIMIT_WINDOW_MS.
 * Kept in memory, so it is per process; behind a proxy the address is the proxy's unless "trust proxy" is set.
 */
@Injectable()
export class ChatRateLimitGuard implements CanActivate {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const max = this.config.get('CHAT_RATE_LIMIT_MAX', { infer: true });
    const windowMs = this.config.get('CHAT_RATE_LIMIT_WINDOW_MS', { infer: true });
    const http = context.switchToHttp();
    const key = http.getRequest<Request>().ip ?? 'unknown';
    const now = Date.now();

    this.forgetExpired(now, windowMs);
    const recent = this.hits.get(key) ?? [];
    if (recent.length >= max) {
      const retryAfter = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
      http.getResponse<Response>().setHeader('Retry-After', String(retryAfter));
      throw new HttpException(`Too many messages. Try again in ${retryAfter}s.`, HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }

  /** Drop timestamps (and clients) outside the window so the map does not grow forever. */
  private forgetExpired(now: number, windowMs: number): void {
    for (const [key, times] of this.hits) {
      const live = times.filter((t) => now - t < windowMs);
      if (live.length === 0) this.hits.delete(key);
      else this.hits.set(key, live);
    }
  }
}
