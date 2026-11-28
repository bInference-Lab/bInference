import { BinferenceError, type Clock, type Logger, type Random } from "@binference/core";
import type { UpdateIntake } from "../ingress/create-telegram-ingress.js";
import { openPollWorker, type PollWorker, type PollWorkerOptions } from "./open-poll-worker.js";
import { floodWaitMs, pollUpdates } from "./poll-updates.js";
import { createPollWatch, type PollWatch } from "./poll-watch.js";
import type { PollerLeases } from "./poller-leases.js";
import type { UpdateFetcher } from "./update-fetcher.js";

/** What {@link runPolling} needs. */
export interface RunPollingOptions extends PollWorkerOptions {
  /** The process's leases, so one token has one poller. */
  readonly leases: PollerLeases;
  /** Where each update goes; usually the Telegram ingress. */
  readonly intake: UpdateIntake;
  readonly clock: Clock;
  readonly random: Random;
  /** Where a stall and its end are logged. */
  readonly logger: Logger;
}

/** One poll worker and the stop of the fetches under way on it. */
interface Cycle {
  readonly worker: PollWorker;
  readonly stop: AbortController;
}

function stalled(): BinferenceError {
  return new BinferenceError({
    code: "telegram.poll_stalled",
    message: "Polling went silent; it starts again on a new poll worker.",
    retryable: true,
  });
}

// The poller's fetches go to the worker of the current cycle; a restart ends the call under way
// on the old one as a retryable fault, so the poller tries again on the new one with its offset.
function cycleFetcher(
  cycle: { readonly current: Cycle },
  watch: PollWatch,
  clock: Clock,
): UpdateFetcher {
  const fetcher: UpdateFetcher = {
    fetch: async (offset, call) => {
      const { worker, stop } = cycle.current;
      watch.moved();
      try {
        return await worker.fetch(offset, { signal: AbortSignal.any([call.signal, stop.signal]) });
      } catch (error) {
        const waitMs = error instanceof Error ? floodWaitMs(error) : undefined;
        if (waitMs !== undefined) {
          watch.waitsUntil(clock.now() + waitMs);
        }
        throw error;
      }
    },
  };
  return fetcher;
}

/**
 * Long-polls one bot from a worker thread until the signal aborts or a fault no retry fixes. It
 * takes the token's lease first: a second poller on the same token fails with
 * `telegram.poller_running`. A watch starts polling again on a new worker after 120 seconds with
 * no `getUpdates` answered and no update stored (`telegram.poll_stalled`, then
 * `telegram.poll_resumed`); the offset carries over, so nothing is lost or acknowledged unstored.
 * The workers end and the lease returns however the run ends.
 */
export async function runPolling(
  options: RunPollingOptions,
  call: { readonly signal: AbortSignal },
): Promise<never> {
  const lease = options.leases.acquire(options.token);
  if (!lease.ok) {
    throw new BinferenceError({
      code: "telegram.poller_running",
      message: "This bot token is polled already in this process; stop that poller first.",
      details: { reason: lease.error },
    });
  }
  const closing = new Set<Promise<void>>();
  const open = (): Cycle => ({
    worker: openPollWorker(options, { onAnswer: () => watch.answered() }),
    stop: new AbortController(),
  });
  const restart = (): void => {
    const old = cycle.current;
    cycle.current = open();
    old.stop.abort(stalled());
    const closed: Promise<void> = old.worker
      .close()
      .catch(() => undefined)
      .finally(() => closing.delete(closed));
    closing.add(closed);
  };
  const watch: PollWatch = createPollWatch({ ...options, restart });
  const cycle = { current: open() };
  const watching = new AbortController();
  const watched = watch.run(AbortSignal.any([call.signal, watching.signal])).catch(() => undefined);
  const intake: UpdateIntake = {
    receive: async (update, receiving) => {
      await options.intake.receive(update, receiving);
      watch.moved();
    },
  };
  try {
    const fetcher = cycleFetcher(cycle, watch, options.clock);
    return await pollUpdates({ ...options, intake, fetcher, signal: call.signal });
  } finally {
    watching.abort();
    await watched;
    await cycle.current.worker.close();
    await Promise.all(closing);
    lease.value.release();
  }
}
