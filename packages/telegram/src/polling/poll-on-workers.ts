import { BinferenceError, type Clock, type Logger, type Random } from "@binference/core";
import type { Api } from "grammy";
import type { UpdateIntake } from "../ingress/create-telegram-ingress.js";
import type { PollWorker, PollWorkerHooks } from "./open-poll-worker.js";
import { createPollConflicts, type PollConflicts } from "./poll-conflicts.js";
import { floodWaitMs, pollUpdates } from "./poll-updates.js";
import { createPollWatch, type PollWatch } from "./poll-watch.js";
import type { UpdateFetcher } from "./update-fetcher.js";

/** What {@link pollOnWorkers} needs. */
export interface PollOnWorkersOptions {
  /** Opens a poll worker, the first and each one after it. */
  readonly openWorker: (hooks: PollWorkerHooks) => PollWorker;
  /** The bot's `Api`, with its throttler, which clears a webhook after a conflict. */
  readonly api: Api;
  /** Where each update goes; usually the Telegram ingress. */
  readonly intake: UpdateIntake;
  readonly clock: Clock;
  readonly random: Random;
  /** Where a stall and its end are logged. */
  readonly logger: Logger;
  /** Stops polling; the run then rejects with the signal's reason. */
  readonly signal: AbortSignal;
}

/** One poll worker and the stop of the fetches under way on it. */
interface Cycle {
  readonly worker: PollWorker;
  readonly stop: AbortController;
}

/** Starts polling again on a new poll worker, ending the calls under way on the old one. */
type Restart = (reason: BinferenceError) => void;

function stalled(): BinferenceError {
  return new BinferenceError({
    code: "telegram.poll_stalled",
    message: "Polling went silent; it starts again on a new poll worker.",
    retryable: true,
  });
}

// The codes of a poll worker whose thread failed or exited: no call to it can succeed again.
const workerEnds: ReadonlySet<string> = new Set([
  "telegram.poller_failed",
  "telegram.poller_closed",
]);

function conflicted(): BinferenceError {
  return new BinferenceError({
    code: "telegram.poll_conflict",
    message: "Another program polls this bot, or a webhook is set for it; polling tries again.",
    retryable: true,
  });
}

function restarted(ended: BinferenceError): BinferenceError {
  return new BinferenceError({
    code: "telegram.poller_restarted",
    message: "The poll worker ended; polling starts again on a new one.",
    retryable: true,
    details: { errorCode: ended.code },
  });
}

// A conflict clears a webhook once and comes back retryable, so the poller backs off and tries
// again, until it has held 2 minutes: then it stays as it came, which ends polling. A fault of
// the worker itself, not of
// Telegram, starts a new worker and comes back retryable, so the poller asks the new one from
// the same offset.
async function afterFault(
  error: Error,
  worker: PollWorker,
  parts: CycleParts & { readonly signal: AbortSignal },
): Promise<Error> {
  const waitMs = floodWaitMs(error);
  if (waitMs !== undefined) {
    parts.watch.waitsUntil(parts.clock.now() + waitMs);
  }
  if (error instanceof BinferenceError && error.code === "telegram.poll_conflict") {
    return (await parts.conflicts.onConflict(parts.signal)) ? conflicted() : error;
  }
  if (!(error instanceof BinferenceError) || !workerEnds.has(error.code)) {
    return error;
  }
  parts.watch.troubled("telegram.poller_restarted", { errorCode: error.code });
  const again = restarted(error);
  if (parts.cycle.current.worker === worker) {
    parts.restart(again);
  }
  return again;
}

/** What the poller's fetcher works with. */
interface CycleParts {
  readonly cycle: { readonly current: Cycle };
  readonly watch: PollWatch;
  readonly clock: Clock;
  readonly restart: Restart;
  readonly conflicts: PollConflicts;
}

// The poller's fetches go to the worker of the current cycle; a restart ends the call under way
// on the old one as a retryable fault, so the poller tries again on the new one with its offset.
function cycleFetcher(parts: CycleParts): UpdateFetcher {
  const fetcher: UpdateFetcher = {
    fetch: async (offset, call) => {
      const { worker, stop } = parts.cycle.current;
      parts.watch.moved();
      try {
        const signal = AbortSignal.any([call.signal, stop.signal]);
        const updates = await worker.fetch(offset, { signal });
        parts.watch.succeeded();
        parts.conflicts.reset();
        return updates;
      } catch (error) {
        throw error instanceof Error && !call.signal.aborted
          ? await afterFault(error, worker, { ...parts, signal: call.signal })
          : error;
      }
    },
  };
  return fetcher;
}

/**
 * Long-polls on poll workers until the signal aborts or a fault no retry fixes. A watch starts
 * polling again on a new worker after 120 seconds with no `getUpdates` answered and no update
 * stored (`telegram.poll_stalled`), and at once after a worker's thread failed or exited
 * (`telegram.poller_failed` or `telegram.poller_closed`, logged as `telegram.poller_restarted`),
 * the poller backing off 1 to 30 seconds. A conflict (`telegram.poll_conflict`: another program
 * polls the token, or a webhook is set on it) deletes the webhook once, keeping the updates
 * Telegram holds, and the poller backs off and tries again; a conflict that still holds 2
 * minutes after its first 409, as another engine polling the token makes, ends polling.
 * The offset carries over, so nothing is lost or
 * acknowledged unstored. Each trouble is logged once until a `getUpdates` succeeds
 * (`telegram.poll_resumed`). Every worker it opened ends however the run ends.
 */
export async function pollOnWorkers(options: PollOnWorkersOptions): Promise<never> {
  const closing = new Set<Promise<void>>();
  const open = (): Cycle => ({
    worker: options.openWorker({ onAnswer: () => watch.answered() }),
    stop: new AbortController(),
  });
  const restart: Restart = (reason) => {
    const old = cycle.current;
    cycle.current = open();
    old.stop.abort(reason);
    const closed: Promise<void> = old.worker
      .close()
      .catch(() => undefined)
      .finally(() => closing.delete(closed));
    closing.add(closed);
  };
  const watch: PollWatch = createPollWatch({ ...options, restart: () => restart(stalled()) });
  const cycle = { current: open() };
  const watching = new AbortController();
  const watched = watch
    .run(AbortSignal.any([options.signal, watching.signal]))
    .catch(() => undefined);
  const intake: UpdateIntake = {
    receive: async (update, receiving) => {
      await options.intake.receive(update, receiving);
      watch.moved();
    },
  };
  try {
    const conflicts = createPollConflicts({ api: options.api, watch, clock: options.clock });
    const fetcher = cycleFetcher({ cycle, watch, clock: options.clock, restart, conflicts });
    return await pollUpdates({ ...options, intake, fetcher });
  } finally {
    watching.abort();
    await watched;
    await cycle.current.worker.close();
    await Promise.all(closing);
  }
}
