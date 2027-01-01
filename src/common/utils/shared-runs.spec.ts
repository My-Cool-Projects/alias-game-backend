import { SharedRuns } from './shared-runs.js';

/** Work that ends when the test says so. */
function controlled() {
  const ends: { resolve: (value: string) => void; reject: (error: Error) => void }[] = [];
  const work = vi.fn(
    () => new Promise<string>((resolve, reject) => void ends.push({ resolve, reject })),
  );
  return { ends, work };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('SharedRuns', () => {
  it('gives those who ask during a run one run that begins after it', async () => {
    const { ends, work } = controlled();
    const runs = new SharedRuns<string>();

    const first = runs.run('a', work);
    const later = [runs.run('a', work), runs.run('a', work), runs.run('a', work)];
    await settle();
    expect(work).toHaveBeenCalledTimes(1);

    ends[0]!.resolve('old');
    expect(await first).toBe('old');
    await settle();
    expect(work).toHaveBeenCalledTimes(2);

    ends[1]!.resolve('new');
    expect(await Promise.all(later)).toEqual(['new', 'new', 'new']);
  });

  it('runs again for who asks while the shared run is going on', async () => {
    const { ends, work } = controlled();
    const runs = new SharedRuns<string>();
    void runs.run('a', work);
    void runs.run('a', work);
    ends[0]!.resolve('1');
    await settle();

    const third = runs.run('a', work);
    ends[1]!.resolve('2');
    await settle();
    ends[2]!.resolve('3');

    expect(await third).toBe('3');
  });

  it('runs at once when nothing runs, and apart for every key', async () => {
    const { ends, work } = controlled();
    const runs = new SharedRuns<string>();
    const a = runs.run('a', work);
    void runs.run('b', work);
    expect(work).toHaveBeenCalledTimes(2);

    ends[0]!.resolve('1');
    await a;
    await settle();
    void runs.run('a', work);
    expect(work).toHaveBeenCalledTimes(3);
  });

  it('goes on after a run that failed, which only its caller hears of', async () => {
    const { ends, work } = controlled();
    const runs = new SharedRuns<string>();
    const first = runs.run('a', work);
    const second = runs.run('a', work);

    ends[0]!.reject(new Error('no answer'));
    await expect(first).rejects.toThrow('no answer');
    await settle();
    ends[1]!.resolve('ok');
    expect(await second).toBe('ok');
  });
});
