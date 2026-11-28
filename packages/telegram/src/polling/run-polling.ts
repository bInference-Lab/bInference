import { BinferenceError, type Clock, type Logger, type Random } from "@binference/core";
import type { Api } from "grammy";
import type { UpdateIntake } from "../ingress/create-telegram-ingress.js";
import { openPollWorker, type PollWorkerOptions } from "./open-poll-worker.js";
import { pollOnWorkers } from "./poll-on-workers.js";
import type { PollerLeases } from "./poller-leases.js";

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
  /** The bot's `Api`, with its throttler, which clears a webhook after a conflict. */
  readonly api: Api;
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
  try {
    return await pollOnWorkers({
      ...options,
      openWorker: (hooks) => openPollWorker(options, hooks),
      signal: call.signal,
    });
  } finally {
    lease.value.release();
  }
}
