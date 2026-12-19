import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import type { Paginated } from '../../common/pagination.js';
import type { Article } from './article.entity.js';
import { ListArticlesQuery } from './articles.dto.js';
import { ArticlesService, type ArticleDetail, type ArticleStats } from './articles.service.js';

@Controller('articles')
export class ArticlesController {
  constructor(private readonly articles: ArticlesService) {}

  @Get()
  list(@Query() query: ListArticlesQuery): Promise<Paginated<Article>> {
    return this.articles.list(query);
  }

  // declared before :id so "stats" is not parsed as an id
  @Get('stats')
  stats(): Promise<ArticleStats> {
    return this.articles.stats();
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string): Promise<ArticleDetail> {
    return this.articles.findOne(id);
  }
}
