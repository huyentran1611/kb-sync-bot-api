import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

export enum SyncStatus {
  Running = 'running',
  Success = 'success',
  Failed = 'failed',
}

export enum SyncTrigger {
  Cron = 'cron',
  Manual = 'manual',
  Cli = 'cli',
}

@Entity('sync_jobs')
export class SyncJob {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'enum', enum: SyncStatus, enumName: 'sync_status', default: SyncStatus.Running })
  status: SyncStatus;

  @Column({ type: 'enum', enum: SyncTrigger, enumName: 'sync_trigger', default: SyncTrigger.Manual })
  trigger: SyncTrigger;

  @Column({ name: 'total_articles', type: 'int', default: 0 })
  totalArticles: number;

  @Column({ name: 'added_count', type: 'int', default: 0 })
  addedCount: number;

  @Column({ name: 'updated_count', type: 'int', default: 0 })
  updatedCount: number;

  @Column({ name: 'skipped_count', type: 'int', default: 0 })
  skippedCount: number;

  @Column({ name: 'removed_count', type: 'int', default: 0 })
  removedCount: number;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage: string | null;

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt: Date;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;
}
