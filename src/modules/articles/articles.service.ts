import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Repository, type FindOptionsWhere } from 'typeorm';
import { paginated, skipOf, type Paginated } from '../../common/pagination.js';
import type { Env } from '../../config/env.js';
import { Article, ArticleStatus } from './article.entity.js';
import type { ListArticlesQuery } from './articles.dto.js';

export interface ArticleStats {
  total: number;
  new: number;
  updated: number;
  unchanged: number;
  /** Articles whose current content is in the vector store. */
  synced: number;
}

export type ArticleDetail = Article & { content: string | null };

@Injectable()
export class ArticlesService {
  constructor(
    @InjectRepository(Article) private readonly articles: Repository<Article>,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async list(query: ListArticlesQuery): Promise<Paginated<Article>> {
    const qb = this.articles.createQueryBuilder('a');
    if (query.status) qb.andWhere('a.status = :status', { status: query.status });
    if (query.search?.trim()) {
      const term = `%${escapeLike(query.search.trim().toLowerCase())}%`;
      // backslash is PostgreSQL's default LIKE escape character (see escapeLike)
      qb.andWhere('(LOWER(a.title) LIKE :term OR LOWER(a.url) LIKE :term)', { term });
    }
    const [items, total] = await qb
      .orderBy('a.lastCrawledAt', 'DESC')
      .addOrderBy('a.title', 'ASC')
      .skip(skipOf(query))
      .take(query.limit)
      .getManyAndCount();
    return paginated(items, total, query.page, query.limit);
  }

  async findOne(id: string): Promise<ArticleDetail> {
    const article = await this.articles.findOneBy({ id } as FindOptionsWhere<Article>);
    if (!article) throw new NotFoundException(`Article ${id} not found`);
    return { ...article, content: await this.readContent(article) };
  }

  async stats(): Promise<ArticleStats> {
    const rows = await this.articles
      .createQueryBuilder('a')
      .select('a.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .groupBy('a.status')
      .getRawMany<{ status: ArticleStatus; count: string }>();
    const by = (s: ArticleStatus) => Number(rows.find((r) => r.status === s)?.count ?? 0);
    const synced = await this.articles.createQueryBuilder('a').where('a.vectorFileId IS NOT NULL').getCount();
    const stats = { new: by(ArticleStatus.New), updated: by(ArticleStatus.Updated), unchanged: by(ArticleStatus.Unchanged) };
    return { total: stats.new + stats.updated + stats.unchanged, ...stats, synced };
  }

  private async readContent(article: Article): Promise<string | null> {
    const storage = resolve(this.config.get('ARTICLES_STORAGE_PATH', { infer: true }));
    try {
      return await readFile(join(storage, article.markdownPath), 'utf8');
    } catch {
      return null;
    }
  }
}

/** Escape LIKE wildcards so user input is matched literally (backslash is PostgreSQL's default escape). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
