import { ServiceUnavailableException } from '@nestjs/common';

import type { Redis } from 'ioredis';
import type { Repository } from 'typeorm';

import type { AppSettings } from './app-settings.entity.js';
import { MaintenanceModeService } from './maintenance-mode.service.js';
import { MAINTENANCE_CHANNEL } from './settings.constants.js';

describe('MaintenanceModeService', () => {
  const findOne = vi.fn();
  const execute = vi.fn();
  const set = vi.fn();
  const where = vi.fn();
  const publish = vi.fn();
  let service: MaintenanceModeService;

  beforeEach(() => {
    vi.resetAllMocks();
    const builder = { update: () => builder, set, where, execute };
    set.mockReturnValue(builder);
    where.mockReturnValue(builder);
    const settings = { findOne, createQueryBuilder: () => builder };
    service = new MaintenanceModeService(
      settings as unknown as Repository<AppSettings>,
      { publish } as unknown as Redis,
    );
  });

  it.each([
    [{ maintenance: true }, true],
    [{ maintenance: false }, false],
    [null, false],
  ])('reads the mode of the row %j as %s', async (row, on) => {
    findOne.mockResolvedValue(row);

    expect(await service.isOn()).toBe(on);
  });

  it('refuses with MAINTENANCE_MODE (503) while it is on', async () => {
    findOne.mockResolvedValue({ maintenance: true });

    const error: unknown = await service.assertOff().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({
      statusCode: 503,
      errorCode: 'MAINTENANCE_MODE',
    });
  });

  it('lets through while it is off', async () => {
    findOne.mockResolvedValue({ maintenance: false });

    await expect(service.assertOff()).resolves.toBeUndefined();
  });

  it('turns it on from off, with its start, and tells the instances', async () => {
    execute.mockResolvedValue({ affected: 1 });

    expect(await service.set(true)).toBe(true);

    const [values] = set.mock.calls[0] as [
      { maintenance: boolean; maintenanceSince: () => string },
    ];
    expect(values.maintenance).toBe(true);
    expect(values.maintenanceSince()).toBe('now()');
    expect(where.mock.calls[0]![1]).toEqual({ id: 1, on: true });
    expect(publish).toHaveBeenCalledWith(MAINTENANCE_CHANNEL, 'on');
  });

  it('turns it off with no start', async () => {
    execute.mockResolvedValue({ affected: 1 });

    expect(await service.set(false)).toBe(true);

    expect(set).toHaveBeenCalledWith({ maintenance: false, maintenanceSince: null });
    expect(publish).toHaveBeenCalledWith(MAINTENANCE_CHANNEL, 'off');
  });

  it('changes nothing when it already is so, but tells the instances again', async () => {
    execute.mockResolvedValue({ affected: 0 });

    expect(await service.set(true)).toBe(false);

    expect(publish).toHaveBeenCalledWith(MAINTENANCE_CHANNEL, 'on');
  });

  it('tells nobody when the change failed', async () => {
    execute.mockRejectedValue(new Error('database down'));

    await expect(service.set(true)).rejects.toThrow('database down');
    expect(publish).not.toHaveBeenCalled();
  });
});
