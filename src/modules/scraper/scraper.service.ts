import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AxiosInstance } from 'axios';
import type { Env } from '../../config/env.js';

export const SCRAPER_HTTP = Symbol('SCRAPER_HTTP');

export interface ScrapedArticle {
  externalId: string;
  title: string;
  url: string;
  /** Article body HTML. */
  html: string;
  updatedAt: string;
}

interface HelpCenterArticle {
  id: number;
  title?: string;
  name?: string;
  html_url: string;
  body?: string | null;
  draft?: boolean;
  updated_at: string;
}

interface HelpCenterPage {
  articles: HelpCenterArticle[];
  next_page: string | null;
}

/**
 * support.optisigns.com is a Zendesk Help Center. Its public Help Center API lists every article
 * together with its HTML body, which is far more reliable (and polite) than crawling page by page.
 */
@Injectable()
export class ScraperService {
  private readonly logger = new Logger(ScraperService.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    @Inject(SCRAPER_HTTP) private readonly http: AxiosInstance,
  ) {}

  /** Discover and fetch articles, most recently updated first. `limit` 0 = all. */
  async fetchArticles(limit = this.config.get('SCRAPER_MAX_ARTICLES', { infer: true })): Promise<ScrapedArticle[]> {
    const locale = this.config.get('SCRAPER_LOCALE', { infer: true });
    const pageSize = this.config.get('SCRAPER_PAGE_SIZE', { infer: true });
    const articles: ScrapedArticle[] = [];
    let skipped = 0;

    for (let page = 1; ; page++) {
      const remaining = limit > 0 ? limit - articles.length : pageSize;
      if (remaining <= 0) break;

      const data = await this.getPage(locale, page, Math.min(pageSize, remaining));
      for (const a of data.articles) {
        const title = (a.title ?? a.name ?? '').trim();
        if (a.draft || !a.body?.trim() || !title) {
          skipped++;
          continue;
        }
        articles.push({
          externalId: String(a.id),
          title,
          url: a.html_url,
          html: a.body,
          updatedAt: a.updated_at,
        });
        if (limit > 0 && articles.length >= limit) break;
      }
      if (!data.next_page || data.articles.length === 0) break;
    }

    this.logger.log(`Discovered ${articles.length} articles${skipped ? ` (skipped ${skipped} drafts/empty)` : ''}`);
    return articles;
  }

  private async getPage(locale: string, page: number, perPage: number): Promise<HelpCenterPage> {
    const maxAttempts = this.config.get('SCRAPER_MAX_ATTEMPTS', { infer: true });
    const retryBaseMs = this.config.get('SCRAPER_RETRY_BASE_MS', { infer: true });
    const path = `/api/v2/help_center/${encodeURIComponent(locale)}/articles.json`;
    const params = { page, per_page: perPage, sort_by: 'updated_at', sort_order: 'desc' };

    for (let attempt = 1; ; attempt++) {
      let data: HelpCenterPage;
      try {
        data = (await this.http.get<HelpCenterPage>(path, { params })).data;
      } catch (err) {
        const response = (err as { response?: { status?: number; headers?: Record<string, string> } }).response;
        const status = response?.status;
        // network errors, 429 and 5xx are transient; other 4xx are not
        const retryable = status === undefined || status === 429 || status >= 500;
        if (!retryable || attempt >= maxAttempts) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(`Failed to fetch articles page ${page}: ${msg}`, { cause: err });
        }
        const retryAfter = Number(response?.headers?.['retry-after']);
        const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : retryBaseMs * 2 ** (attempt - 1);
        this.logger.warn(`Page ${page} failed (${status ?? 'network'}); retry ${attempt}/${maxAttempts - 1} in ${delay}ms`);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      if (!data || !Array.isArray(data.articles)) {
        throw new Error(`Failed to fetch articles page ${page}: unexpected response (no "articles" array)`);
      }
      return data;
    }
  }
}
