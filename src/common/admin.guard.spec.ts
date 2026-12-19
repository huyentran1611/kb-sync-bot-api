import type { ExecutionContext } from '@nestjs/common';
import { UnauthorizedException } from '@nestjs/common';
import { AdminGuard } from './admin.guard.js';

const guard = new AdminGuard({ get: () => 'the-admin-token-0001' } as never);
const ctx = (authorization?: string) => ({ switchToHttp: () => ({ getRequest: () => ({ headers: { authorization } }) }) }) as unknown as ExecutionContext;

describe('AdminGuard', () => {
  it('accepts the configured token', () => {
    expect(guard.canActivate(ctx('Bearer the-admin-token-0001'))).toBe(true);
  });

  it.each([undefined, '', 'the-admin-token-0001', 'Basic the-admin-token-0001', 'Bearer ', 'Bearer wrong', 'Bearer the-admin-token-0001x', 'bearer the-admin-token-0001'])(
    'rejects %j',
    (header) => {
      expect(() => guard.canActivate(ctx(header))).toThrow(UnauthorizedException);
    },
  );
});
