import type { Clock, LogFields, Logger } from "@binference/core";

/** How long polling may go without a sign of life before the poller starts it again. */
export const pollStallMs = 120_000;
const checkEveryMs = 30_000;

/** Watches one bot's polling for a stall, and logs each kind of trouble once until it ends. */
export interface PollWatch {
  /** A `getUpdates` went out, or an update it brought was stored. */
  moved(): void;
  /** The poll worker answered a `getUpdates`, with updates or a fault. */
  answered(): void;
  /** A `getUpdates` brought its updates: any trouble logged since the last one has ended. */
  succeeded(): void;
  /** Logs the trouble at warn, unless it was logged since the last `getUpdates` that succeeded. */
  troubled(event: string, fields?: LogFields): void;
  /** The poller waits until then because Telegram asked it to; no stall is counted before. */
  waitsUntil(atMs: number): void;
  /** Checks every 30 seconds until the signal aborts, then rejects with its reason. */
  run(signal: AbortSignal): Promise<never>;
}

/** What {@link createPollWatch} needs. */
export interface PollWatchOptions {
  readonly clock: Clock;
  readonly logger: Logger;
  /** Starts polling again: a new poll worker, with the call under way on the old one ended. */
  readonly restart: () => void;
}

interface WatchState {
  readonly movedAtMs: number;
  readonly answeredAtMs: number;
  readonly checkedAtMs: number;
  readonly waitsUntilMs: number;
  readonly isStalled: boolean;
  /** When a `getUpdates` last brought its updates. */
  readonly succeededAtMs: number;
  /** The troubles logged since then. */
  readonly troubles: readonly string[];
}

// The state of a watch whose polling last moved, answered and succeeded at `atMs`.
function stateAt(atMs: number): WatchState {
  return {
    movedAtMs: atMs,
    answeredAtMs: atMs,
    checkedAtMs: atMs,
    waitsUntilMs: 0,
    isStalled: false,
    succeededAtMs: atMs,
    troubles: [],
  };
}

/** What a check found: nothing, the start of a stall, or a stall going on. */
type Stall = "none" | "began" | "lasts";

interface Checked {
  readonly next: WatchState;
  readonly stall: Stall;
}

// After a gap of two stall windows between checks, as a machine's sleep leaves, the watch starts
// counting again rather than read the gap as a stall.
function checked(state: WatchState, now: number): Checked {
  if (now - state.checkedAtMs > pollStallMs * 2) {
    return { next: { ...state, checkedAtMs: now, movedAtMs: now }, stall: "none" };
  }
  if (now <= state.waitsUntilMs || now - state.movedAtMs <= pollStallMs) {
    return { next: { ...state, checkedAtMs: now }, stall: "none" };
  }
  const next = { ...state, checkedAtMs: now, movedAtMs: now, isStalled: true };
  return { next, stall: state.isStalled ? "lasts" : "began" };
}

/**
 * Creates the watch on one bot's polling. Once 120 seconds pass with no `getUpdates` sent or
 * answered and no update stored, outside a flood wait, it starts polling again, and again after
 * each further 120 seconds of silence. The first restart of a stall logs `telegram.poll_stalled`.
 * Each trouble is logged once until a `getUpdates` succeeds, which then logs
 * `telegram.poll_resumed`.
 */
export function createPollWatch(options: PollWatchOptions): PollWatch {
  let state = stateAt(options.clock.now());
  const troubled = (event: string, fields: LogFields = {}): void => {
    if (!state.troubles.includes(event)) {
      options.logger.warn(event, fields);
      state = { ...state, troubles: [...state.troubles, event] };
    }
  };
  const checkNow = (): void => {
    const now = options.clock.now();
    const { next, stall } = checked(state, now);
    const silentMs = now - state.answeredAtMs;
    state = next;
    if (stall === "began") {
      troubled("telegram.poll_stalled", { durationMs: silentMs });
    }
    if (stall !== "none") {
      options.restart();
    }
  };
  return {
    moved: () => {
      state = { ...state, movedAtMs: options.clock.now() };
    },
    answered: () => {
      const now = options.clock.now();
      state = { ...state, movedAtMs: now, answeredAtMs: now, isStalled: false };
    },
    succeeded: () => {
      const now = options.clock.now();
      if (state.troubles.length > 0) {
        options.logger.info("telegram.poll_resumed", { durationMs: now - state.succeededAtMs });
      }
      state = { ...stateAt(now), checkedAtMs: state.checkedAtMs, waitsUntilMs: state.waitsUntilMs };
    },
    troubled,
    waitsUntil: (atMs) => {
      state = { ...state, waitsUntilMs: Math.max(state.waitsUntilMs, atMs) };
    },
    run: async (signal) => {
      for (;;) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one check after each wait, in order
        await options.clock.sleep(checkEveryMs, signal);
        checkNow();
      }
    },
  };
}
