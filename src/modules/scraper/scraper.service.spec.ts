import '../../../test/support/quiet-logs.js';
import type { AxiosInstance } from 'axios';
import { ScraperService } from './scraper.service.js';

const article = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Article ${id}`,
  html_url: `https://support.optisigns.com/hc/en-us/articles/${id}`,
  body: `<p>Body ${id}</p>`,
  draft: false,
  updated_at: '2026-12-01T00:00:00Z',
  ...extra,
});

function setup(pages: unknown[], overrides: Record<string, unknown> = {}) {
  const get = vi.fn();
  pages.forEach((p) => (p instanceof Error ? get.mockRejectedValueOnce(p) : get.mockResolvedValueOnce({ data: p })));
  const values: Record<string, unknown> = {
    SCRAPER_LOCALE: 'en-us',
    SCRAPER_MAX_ARTICLES: 0,
    SCRAPER_PAGE_SIZE: 100,
    SCRAPER_MAX_ATTEMPTS: 4,
    SCRAPER_RETRY_BASE_MS: 1,
    ...overrides,
  };
  const config = { get: (k: string) => values[k] };
  return { get, svc: new ScraperService(config as never, { get } as unknown as AxiosInstance) };
}

const httpError = (status: number, headers: Record<string, string> = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status, headers } });

describe('ScraperService', () => {
  it('follows pagination and maps articles', async () => {
    const { svc, get } = setup([
      { articles: [article(1), article(2)], next_page: 'https://x/api?page=2' },
      { articles: [article(3)], next_page: null },
    ]);
    const out = await svc.fetchArticles();
    expect(out.map((a) => a.externalId)).toEqual(['1', '2', '3']);
    expect(out[0]).toEqual({
      externalId: '1',
      title: 'Article 1',
      url: 'https://support.optisigns.com/hc/en-us/articles/1',
      html: '<p>Body 1</p>',
      updatedAt: '2026-12-01T00:00:00Z',
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[0][0]).toBe('/api/v2/help_center/en-us/articles.json');
    expect(get.mock.calls[1][1].params.page).toBe(2);
  });

  it('stops at the limit, even mid-page, and asks for no more than needed', async () => {
    const { svc, get } = setup([{ articles: [article(1), article(2), article(3)], next_page: 'next' }]);
    const out = await svc.fetchArticles(2);
    expect(out).toHaveLength(2);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][1].params.per_page).toBe(2);
  });

  it('uses SCRAPER_MAX_ARTICLES by default', async () => {
    const { svc } = setup([{ articles: [article(1), article(2)], next_page: 'next' }], { SCRAPER_MAX_ARTICLES: 1 });
    expect(await svc.fetchArticles()).toHaveLength(1);
  });

  it('skips drafts, empty bodies and untitled articles without counting them toward the limit', async () => {
    const { svc } = setup([
      {
        articles: [
          article(1, { draft: true }),
          article(2, { body: '  ' }),
          article(3, { body: null }),
          article(4, { title: ' ', name: '' }),
          article(5),
        ],
        next_page: null,
      },
    ]);
    const out = await svc.fetchArticles(1);
    expect(out.map((a) => a.externalId)).toEqual(['5']);
  });

  it('falls back to "name" when "title" is missing', async () => {
    const { svc } = setup([{ articles: [article(1, { title: undefined, name: 'From name' })], next_page: null }]);
    expect((await svc.fetchArticles())[0].title).toBe('From name');
  });

  it('retries 429 (honouring Retry-After) and then succeeds', async () => {
    const { svc, get } = setup([httpError(429, { 'retry-after': '0.01' }), { articles: [article(1)], next_page: null }]);
    expect(await svc.fetchArticles()).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('does not retry client errors', async () => {
    const { svc, get } = setup([httpError(404)]);
    await expect(svc.fetchArticles()).rejects.toThrow(/Failed to fetch articles page 1: HTTP 404/);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('rejects an unexpected response shape without retrying', async () => {
    const { svc, get } = setup([{ nope: true }]);
    await expect(svc.fetchArticles()).rejects.toThrow(/unexpected response/);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('asks for the configured page size', async () => {
    const { svc, get } = setup([{ articles: [article(1)], next_page: null }], { SCRAPER_PAGE_SIZE: 25 });
    await svc.fetchArticles();
    expect(get.mock.calls[0][1].params.per_page).toBe(25);
  });

  it('gives up after the configured number of attempts, backing off exponentially', async () => {
    const { svc, get } = setup([httpError(503), httpError(503), httpError(503)], { SCRAPER_MAX_ATTEMPTS: 3, SCRAPER_RETRY_BASE_MS: 5 });
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    await expect(svc.fetchArticles()).rejects.toThrow(/Failed to fetch articles page 1: HTTP 503/);
    expect(get).toHaveBeenCalledTimes(3);
    const delays = timeout.mock.calls.map((c) => c[1]).filter((d) => d === 5 || d === 10);
    expect(delays).toEqual([5, 10]);
    timeout.mockRestore();
  });

  it('retries a network error (no response) and then succeeds', async () => {
    const { svc, get } = setup([new Error('ECONNRESET'), { articles: [article(1)], next_page: null }]);
    expect(await svc.fetchArticles()).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
