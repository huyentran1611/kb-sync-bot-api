import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import type { Env } from '../config/env.js';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Lets a request through only with `Authorization: Bearer <ADMIN_API_TOKEN>`. */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const header = context.switchToHttp().getRequest<Request>().headers.authorization;
    const match = /^Bearer (.+)$/.exec(header ?? '');
    // compare fixed-length digests so the check does not leak the token length or content through timing
    if (!match || !timingSafeEqual(digest(match[1]), digest(this.config.get('ADMIN_API_TOKEN', { infer: true })))) {
      throw new UnauthorizedException('Missing or invalid admin token');
    }
    return true;
  }
}
