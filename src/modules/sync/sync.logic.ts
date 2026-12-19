import { Article, ArticleStatus } from '../articles/article.entity.js';

/**
 * Decide what a sync run must do with an article, by comparing SHA-256 hashes.
 *
 * - no row yet                              -> new
 * - never reached the vector store, or the  -> updated (re-upload)
 *   hash differs from what is stored there
 * - same hash and already uploaded          -> unchanged (skip)
 */
export function decideAction(
  existing: Pick<Article, 'contentHash' | 'vectorFileId'> | undefined,
  newHash: string,
): ArticleStatus {
  if (!existing) return ArticleStatus.New;
  if (!existing.vectorFileId || existing.contentHash !== newHash) return ArticleStatus.Updated;
  return ArticleStatus.Unchanged;
}
