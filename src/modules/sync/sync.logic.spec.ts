import { ArticleStatus } from '../articles/article.entity.js';
import { decideAction } from './sync.logic.js';

describe('decideAction (SHA-256 change detection)', () => {
  it('new article -> new', () => {
    expect(decideAction(undefined, 'h1')).toBe(ArticleStatus.New);
  });
  it('same hash and already uploaded -> unchanged', () => {
    expect(decideAction({ contentHash: 'h1', vectorFileId: 'file-1' }, 'h1')).toBe(ArticleStatus.Unchanged);
  });
  it('different hash -> updated', () => {
    expect(decideAction({ contentHash: 'h1', vectorFileId: 'file-1' }, 'h2')).toBe(ArticleStatus.Updated);
  });
  it('same hash but never reached the vector store -> retried as updated', () => {
    expect(decideAction({ contentHash: 'h1', vectorFileId: null }, 'h1')).toBe(ArticleStatus.Updated);
  });
});
