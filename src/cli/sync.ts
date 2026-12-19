/**
 * One-shot synchronization:   npm run sync [-- --dry-run]
 *
 * Exit code 0 = synchronization succeeded, 1 = it failed (or another one is running).
 * `--dry-run` crawls and writes the Markdown files and reports what would be added/updated/skipped,
 * without uploading anything.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CliModule } from './cli.module.js';
import { SyncStatus, SyncTrigger } from '../modules/sync/sync-job.entity.js';
import { SyncService } from '../modules/sync/sync.service.js';

async function main(): Promise<number> {
  const logger = new Logger('SyncCli');
  const dryRun = process.argv.includes('--dry-run');
  const app = await NestFactory.createApplicationContext(CliModule, { logger: ['log', 'warn', 'error'] });
  try {
    const sync = app.get(SyncService);
    if (dryRun) {
      await sync.dryRun();
      return 0;
    }
    const job = await sync.runNow(SyncTrigger.Cli);
    if (job.status !== SyncStatus.Success) {
      logger.error(`Synchronization failed: ${job.errorMessage}`);
      return 1;
    }
    return 0;
  } catch (err) {
    logger.error(err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    await app.close();
  }
}

process.exitCode = await main();
