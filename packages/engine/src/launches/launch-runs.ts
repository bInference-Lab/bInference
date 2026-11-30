/**
 * Launch work that runs past the call that started it, a draft's Start or a launch's upload, each
 * on a signal of its own that ends at its time or when the engine closes them (decisions 0285 and
 * 0479).
 */
export interface LaunchRuns {
  /**
   * Runs one piece of work on its own signal, and answers what it answers; a fault rejects the
   * answer and is kept from no one else.
   */
  run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /** Settles once every run going now has ended. */
  idle(): Promise<void>;
  /** Stops every run going now, as an engine stop does, and settles once each ended. */
  close(): Promise<void>;
}

/** Creates the {@link LaunchRuns} of one engine, each run ending at most `runMostMs` after it began. */
export function createLaunchRuns(runMostMs: number): LaunchRuns {
  const stop = new AbortController();
  const running = new Set<Promise<void>>();
  return {
    async run(work) {
      const going = work(AbortSignal.any([stop.signal, AbortSignal.timeout(runMostMs)]));
      const leave = (): undefined => {
        running.delete(settled);
        return undefined;
      };
      const settled: Promise<void> = going.then(leave, leave);
      running.add(settled);
      return going;
    },
    idle: async () => {
      await Promise.all(running);
    },
    close: async () => {
      stop.abort(new Error("The engine stopped."));
      await Promise.all(running);
    },
  };
}
