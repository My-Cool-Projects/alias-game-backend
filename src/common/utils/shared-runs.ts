interface Runs<T> {
  current: Promise<T>;
  /** The run after the current one, for everybody who asked meanwhile. */
  next: Promise<T> | null;
}

/**
 * Spares repeated work on one key, such as a room, when many ask at once: one
 * run at a time, and those who ask during it share the next one. They do not
 * join the run that is going on, as it may have read its data before the
 * change that made them ask.
 *
 * A run must not wait for another one of the same key: it would wait for itself.
 */
export class SharedRuns<T> {
  private readonly runs = new Map<string, Runs<T>>();

  /** The result of a run that began after this call, this one's or a shared one. */
  run(key: string, work: () => Promise<T>): Promise<T> {
    const runs = this.runs.get(key);
    if (!runs) return this.start(key, work);
    runs.next ??= runs.current.then(
      () => this.start(key, work),
      () => this.start(key, work),
    );
    return runs.next;
  }

  private start(key: string, work: () => Promise<T>): Promise<T> {
    const runs: Runs<T> = { current: work(), next: null };
    this.runs.set(key, runs);
    const done = () => {
      if (!runs.next) this.runs.delete(key);
    };
    runs.current.then(done, done);
    return runs.current;
  }
}
