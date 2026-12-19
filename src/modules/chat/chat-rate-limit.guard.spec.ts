import type { ExecutionContext } from '@nestjs/common';
import { HttpException } from '@nestjs/common';
import { ChatRateLimitGuard } from './chat-rate-limit.guard.js';

function setup(max = 2, windowMs = 1000) {
  const guard = new ChatRateLimitGuard({ get: (k: string) => ({ CHAT_RATE_LIMIT_MAX: max, CHAT_RATE_LIMIT_WINDOW_MS: windowMs })[k] } as never);
  const setHeader = vi.fn();
  const ctx = (ip: string) => ({ switchToHttp: () => ({ getRequest: () => ({ ip }), getResponse: () => ({ setHeader }) }) }) as unknown as ExecutionContext;
  return { guard, ctx, setHeader };
}

describe('ChatRateLimitGuard', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('lets a client send up to the limit, then answers 429 with Retry-After', () => {
    const { guard, ctx, setHeader } = setup(2, 1000);
    expect(guard.canActivate(ctx('1.1.1.1'))).toBe(true);
    expect(guard.canActivate(ctx('1.1.1.1'))).toBe(true);
    const err = (() => {
      try {
        guard.canActivate(ctx('1.1.1.1'));
      } catch (e) {
        return e as HttpException;
      }
    })();
    expect(err?.getStatus()).toBe(429);
    expect(setHeader).toHaveBeenCalledWith('Retry-After', '1');
  });

  it('counts each client separately', () => {
    const { guard, ctx } = setup(1);
    expect(guard.canActivate(ctx('1.1.1.1'))).toBe(true);
    expect(guard.canActivate(ctx('2.2.2.2'))).toBe(true);
    expect(() => guard.canActivate(ctx('1.1.1.1'))).toThrow(HttpException);
  });

  it('lets the client send again once the window has passed', () => {
    const { guard, ctx } = setup(1, 1000);
    guard.canActivate(ctx('1.1.1.1'));
    expect(() => guard.canActivate(ctx('1.1.1.1'))).toThrow(HttpException);
    vi.advanceTimersByTime(1001);
    expect(guard.canActivate(ctx('1.1.1.1'))).toBe(true);
  });

  it('does not count a refused attempt, so the wait does not grow', () => {
    const { guard, ctx } = setup(1, 1000);
    guard.canActivate(ctx('1.1.1.1'));
    for (let i = 0; i < 5; i++) expect(() => guard.canActivate(ctx('1.1.1.1'))).toThrow(HttpException);
    vi.advanceTimersByTime(1001);
    expect(guard.canActivate(ctx('1.1.1.1'))).toBe(true);
  });
});
