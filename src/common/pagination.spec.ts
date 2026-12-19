import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PaginationQuery, paginated, skipOf } from './pagination.js';

const parse = (plain: Record<string, unknown>) => plainToInstance(PaginationQuery, plain);

describe('PaginationQuery', () => {
  it('defaults to page 1, limit 20', async () => {
    const q = parse({});
    expect(await validate(q)).toHaveLength(0);
    expect([q.page, q.limit]).toEqual([1, 20]);
  });

  it('converts query-string values to numbers', async () => {
    const q = parse({ page: '3', limit: '50' });
    expect(await validate(q)).toHaveLength(0);
    expect([q.page, q.limit]).toEqual([3, 50]);
  });

  it.each([{ page: '0' }, { page: '-1' }, { page: 'abc' }, { limit: '0' }, { limit: '101' }, { limit: '1.5' }])(
    'rejects %j',
    async (plain) => {
      expect((await validate(parse(plain))).length).toBeGreaterThan(0);
    },
  );
});

describe('helpers', () => {
  it('skipOf returns the offset for a page', () => {
    expect(skipOf(parse({ page: '1', limit: '20' }))).toBe(0);
    expect(skipOf(parse({ page: '3', limit: '20' }))).toBe(40);
  });
  it('paginated wraps items with metadata', () => {
    expect(paginated(['a'], 7, 2, 1)).toEqual({ items: ['a'], total: 7, page: 2, limit: 1 });
  });
});
