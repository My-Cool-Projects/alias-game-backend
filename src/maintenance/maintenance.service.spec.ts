import type { Queue } from 'bullmq';

import type { AppConfig } from '../config/config.types.js';
import type { AbandonedRooms } from '../game/abandoned-rooms.js';
import { CLEAN_UP_EVERY_MS, CLEAN_UP_JOB, CLEAN_UP_SCHEDULER_ID } from './maintenance.constants.js';
import { MaintenanceService } from './maintenance.service.js';

describe('MaintenanceService', () => {
  const queue = { upsertJobScheduler: vi.fn(), removeJobScheduler: vi.fn() };
  const abandonedRooms = { closeAbandoned: vi.fn() };

  const service = (enabled: boolean) =>
    new MaintenanceService(
      abandonedRooms as unknown as AbandonedRooms,
      queue as unknown as Queue,
      { get: () => enabled } as unknown as AppConfig,
    );

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sets the schedule of the clean-up, every 5 minutes', async () => {
    await service(true).onApplicationBootstrap();

    expect(CLEAN_UP_EVERY_MS).toBe(5 * 60 * 1000);
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      CLEAN_UP_SCHEDULER_ID,
      { every: CLEAN_UP_EVERY_MS },
      { name: CLEAN_UP_JOB },
    );
    expect(queue.removeJobScheduler).not.toHaveBeenCalled();
  });

  it('removes the schedule when the jobs are off', async () => {
    await service(false).onApplicationBootstrap();

    expect(queue.removeJobScheduler).toHaveBeenCalledWith(CLEAN_UP_SCHEDULER_ID);
    expect(queue.upsertJobScheduler).not.toHaveBeenCalled();
  });

  it('starts even when Redis refuses the schedule', async () => {
    queue.upsertJobScheduler.mockRejectedValueOnce(new Error('down'));

    await expect(service(true).onApplicationBootstrap()).resolves.toBeUndefined();
  });
});
