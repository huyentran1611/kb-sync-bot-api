import '../../../test/support/quiet-logs.js';
import { SyncTrigger } from '../sync/sync-job.entity.js';
import { SyncSchedulerService } from './scheduler.service.js';

function setup(settings: Record<string, unknown>, runNow: () => Promise<unknown> = async () => ({ status: 'success' })) {
  const jobs = new Map<string, { stop: () => void }>();
  const registry = {
    addCronJob: (name: string, job: { stop: () => void }) => jobs.set(name, job),
    doesExist: (_type: string, name: string) => jobs.has(name),
    getCronJob: (name: string) => jobs.get(name),
  };
  const sync = { runNow: vi.fn(runNow) };
  const service = new SyncSchedulerService({ get: (k: string) => settings[k] } as never, registry as never, sync as never);
  return { service, jobs, sync };
}

const enabled = { SCRAPER_CRON_ENABLED: true, SCRAPER_DAILY_CRON: '0 0 * * *', SCRAPER_TIMEZONE: 'UTC' };

describe('SyncSchedulerService', () => {
  it('schedules nothing when SCRAPER_CRON_ENABLED is false', () => {
    const { service, jobs } = setup({ ...enabled, SCRAPER_CRON_ENABLED: false });
    service.onModuleInit();
    expect(jobs.size).toBe(0);
  });

  it('registers and starts the daily job when enabled, and stops it on shutdown', () => {
    const { service, jobs } = setup(enabled);
    service.onModuleInit();
    expect(jobs.has('daily-sync')).toBe(true);
    const stop = vi.spyOn(jobs.get('daily-sync')!, 'stop');
    service.onModuleDestroy();
    expect(stop).toHaveBeenCalled();
  });

  it('fails at boot on an invalid cron expression instead of never syncing', () => {
    const { service } = setup({ ...enabled, SCRAPER_DAILY_CRON: 'not a cron' });
    expect(() => service.onModuleInit()).toThrow();
  });

  it('runs a cron-triggered sync on each tick', async () => {
    const { service, sync } = setup(enabled);
    await service.tick();
    expect(sync.runNow).toHaveBeenCalledWith(SyncTrigger.Cron);
  });

  it('survives a sync that is refused or throws, so the next day still runs', async () => {
    const { service } = setup(enabled, async () => {
      throw new Error('a sync is already running');
    });
    await expect(service.tick()).resolves.toBeUndefined();
  });

  it('does nothing on shutdown when no job was registered', () => {
    const { service } = setup({ ...enabled, SCRAPER_CRON_ENABLED: false });
    service.onModuleInit();
    expect(() => service.onModuleDestroy()).not.toThrow();
  });
});
