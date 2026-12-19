import type { ArticleStatus } from '../articles/article.entity.js';
import type { ScrapedArticle } from '../scraper/scraper.service.js';

export interface PreparedArticle {
  scraped: ScrapedArticle;
  slug: string;
  /** File name inside the storage folder. */
  filename: string;
  document: string;
  hash: string;
  action: ArticleStatus;
}

export interface SyncSummary {
  total: number;
  added: number;
  updated: number;
  skipped: number;
  failed: number;
}
