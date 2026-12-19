import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export enum ArticleStatus {
  New = 'new',
  Updated = 'updated',
  Unchanged = 'unchanged',
}

@Entity('articles')
export class Article {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Stable id of the article on the support site (survives title/URL changes). */
  @Column({ name: 'external_id', type: 'varchar', length: 64, unique: true })
  externalId: string;

  @Column({ type: 'varchar', length: 512 })
  title: string;

  @Column({ type: 'varchar', length: 512, unique: true })
  slug: string;

  @Column({ type: 'text' })
  url: string;

  /** File name of the stored Markdown, e.g. "add-youtube-video.md". */
  @Column({ name: 'markdown_path', type: 'text' })
  markdownPath: string;

  /** SHA-256 of the Markdown that is currently in the vector store. */
  @Column({ name: 'content_hash', type: 'varchar', length: 64 })
  contentHash: string;

  @Column({ name: 'vector_file_id', type: 'varchar', length: 128, nullable: true })
  vectorFileId: string | null;

  /** What the latest sync run did with this article. */
  @Column({ type: 'enum', enum: ArticleStatus, enumName: 'article_status', default: ArticleStatus.New })
  status: ArticleStatus;

  @Column({ name: 'last_crawled_at', type: 'timestamptz' })
  lastCrawledAt: Date;

  @Column({ name: 'last_synced_at', type: 'timestamptz', nullable: true })
  lastSyncedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
