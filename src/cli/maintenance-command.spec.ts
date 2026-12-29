import type { MaintenanceModeService } from '../settings/maintenance-mode.service.js';
import { parseMaintenanceArgs, runMaintenance } from './maintenance-command.js';

describe('maintenance command', () => {
  const isOn = vi.fn();
  const set = vi.fn();
  const mode = { isOn, set } as unknown as MaintenanceModeService;
  let out: string;

  const output = { out: (text: string) => (out += text) };

  beforeEach(() => {
    vi.resetAllMocks();
    out = '';
  });

  it.each([['on'], ['off'], ['status']])('takes %s', (action) => {
    expect(parseMaintenanceArgs([action])).toBe(action);
  });

  it.each([[[]], [['enable']], [['on', 'now']], [['ON']]])('refuses the arguments %j', (args) => {
    expect(parseMaintenanceArgs(args)).toBeNull();
  });

  it.each([
    ['on', true],
    ['off', false],
  ] as const)('turns it %s', async (action, on) => {
    set.mockResolvedValue(true);

    await runMaintenance(action, mode, output);

    expect(set).toHaveBeenCalledWith(on);
    expect(out).toBe(`The maintenance mode is now ${action}.\n`);
  });

  it('says so when it already was', async () => {
    set.mockResolvedValue(false);

    await runMaintenance('on', mode, output);

    expect(out).toBe('The maintenance mode was already on; the players were warned again.\n');
  });

  it.each([
    [true, 'on'],
    [false, 'off'],
  ])('tells the status (%s) and changes nothing', async (on, word) => {
    isOn.mockResolvedValue(on);

    await runMaintenance('status', mode, output);

    expect(out).toBe(`The maintenance mode is ${word}.\n`);
    expect(set).not.toHaveBeenCalled();
  });
});
