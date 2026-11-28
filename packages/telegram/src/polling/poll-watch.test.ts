import type { Clock } from "@binference/core";
import { createManualClock, createMemoryLogger } from "@binference/core/testing";
import { describe, expect, it } from "vitest";
import { createPollWatch } from "./poll-watch.js";

function watched(clock: Clock) {
  const logger = createMemoryLogger({ subsystem: "telegram" });
  const restarts: number[] = [];
  const watch = createPollWatch({ clock, logger, restart: () => restarts.push(clock.now()) });
  const stop = new AbortController();
  const run = watch.run(stop.signal).catch(() => undefined);
  const events = (): readonly string[] => logger.records().map((record) => record.event);
  const end = async (): Promise<void> => {
    stop.abort();
    await run;
  };
  return { watch, restarts, events, end };
}

// A clock whose time the test sets and whose one sleeper the test wakes, so a check can come late.
function steppedClock() {
  const state = { now: 1, wake: (): void => undefined };
  const clock: Clock = {
    now: () => state.now,
    sleep: async (_delayMs, signal) =>
      new Promise((resolve, reject) => {
        state.wake = resolve;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  };
  const checkAt = async (atMs: number): Promise<void> => {
    state.now = atMs;
    state.wake();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { clock, checkAt };
}

describe("createPollWatch", () => {
  it("starts polling again after each 120 s of silence and logs the stall once", async () => {
    const clock = createManualClock(1);
    const { watch, restarts, events, end } = watched(clock);
    await clock.advance(300_000);
    expect(restarts).toStrictEqual([150_001, 300_001]);
    expect(events()).toStrictEqual(["telegram.poll_stalled"]);
    watch.answered();
    expect(events()).toStrictEqual(["telegram.poll_stalled"]);
    watch.succeeded();
    expect(events()).toStrictEqual(["telegram.poll_stalled", "telegram.poll_resumed"]);
    await end();
  });

  it("counts no stall while Telegram's flood wait runs", async () => {
    const clock = createManualClock(1);
    const { watch, restarts, end } = watched(clock);
    watch.waitsUntil(200_001);
    await clock.advance(210_000);
    expect(restarts).toStrictEqual([210_001]);
    await end();
  });

  it("reads a check 10 minutes late as the machine's sleep, not as silence", async () => {
    const { clock, checkAt } = steppedClock();
    const { restarts, end } = watched(clock);
    await checkAt(30_001);
    await checkAt(630_001);
    await checkAt(660_001);
    expect(restarts).toStrictEqual([]);
    await checkAt(780_001);
    expect(restarts).toStrictEqual([780_001]);
    await end();
  });
});
