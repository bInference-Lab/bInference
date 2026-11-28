import { BinferenceError, type JsonValue } from "@binference/core";
import {
  createManualClock,
  createMemoryLogger,
  createSeededRandom,
} from "@binference/core/testing";
import { Api } from "grammy";
import { describe, expect, it } from "vitest";
import type { UpdateIntake } from "../ingress/create-telegram-ingress.js";
import { createFakeBotApi, type FakeBotApi, fakeBotToken } from "../testing/fake-bot-api.js";
import { ownerId, textUpdate } from "../testing/update-fixtures.js";
import type { PollWorker } from "./open-poll-worker.js";
import { pollOnWorkers } from "./poll-on-workers.js";
import { createApiFetcher } from "./update-fetcher.js";

const stop = new Error("stopped by the test");

function ended(code: "telegram.poller_failed" | "telegram.poller_closed"): BinferenceError {
  return new BinferenceError({ code, message: "The poll worker has ended." });
}

interface Workers {
  readonly open: () => PollWorker;
  readonly opened: () => number;
  readonly closed: () => number;
}

/** A worker that ends once it has answered this many fetches, with this fault. */
interface Ending {
  readonly after: number;
  readonly fault: BinferenceError;
}

// Poll workers over the fake Bot API, in this thread. The ones `endings` names end as a worker
// thread that failed or exited does; the rest poll on.
function workersOf(botApi: FakeBotApi, endings: readonly Ending[]): Workers {
  const fetcher = createApiFetcher(new Api(fakeBotToken, { fetch: botApi.fetch }));
  const counts = { opened: 0, closed: 0 };
  const open = (): PollWorker => {
    const ending = endings[counts.opened];
    counts.opened += 1;
    const fetches = { count: 0 };
    return {
      fetch: async (offset, call) => {
        fetches.count += 1;
        if (ending !== undefined && fetches.count > ending.after) {
          throw ending.fault;
        }
        return fetcher.fetch(offset, call);
      },
      close: async () => {
        counts.closed += 1;
        await Promise.resolve();
      },
    };
  };
  return { open, opened: () => counts.opened, closed: () => counts.closed };
}

function storing(): { readonly intake: UpdateIntake; readonly ids: () => readonly number[] } {
  const stored: JsonValue[] = [];
  const intake: UpdateIntake = {
    receive: async (update) => {
      stored.push(update);
      await Promise.resolve();
    },
  };
  const ids = (): readonly number[] =>
    stored.map((update) => (update as { readonly update_id: number }).update_id);
  return { intake, ids };
}

describe("pollOnWorkers", () => {
  it("starts a worker that failed or ended again after a backoff, from the same offset", async () => {
    const botApi = createFakeBotApi();
    const workers = workersOf(botApi, [
      { after: 1, fault: ended("telegram.poller_failed") },
      { after: 0, fault: ended("telegram.poller_closed") },
    ]);
    const { intake, ids } = storing();
    const clock = createManualClock(1);
    const logger = createMemoryLogger({ subsystem: "telegram" });
    const controller = new AbortController();
    botApi.push(textUpdate({ updateId: 1, from: ownerId, text: "one" }));
    const run = pollOnWorkers({
      openWorker: workers.open,
      intake,
      clock,
      random: createSeededRandom(3),
      logger,
      signal: controller.signal,
    });
    await clock.advance(0);
    expect(ids()).toStrictEqual([1]);
    expect(workers.opened()).toBe(2);
    await clock.advance(1_000);
    expect(workers.opened()).toBe(3);
    await clock.advance(2_000);
    await botApi.idle();
    botApi.push(textUpdate({ updateId: 2, from: ownerId, text: "two" }));
    await botApi.idle();
    expect(ids()).toStrictEqual([1, 2]);
    expect(workers.closed()).toBe(2);
    expect(logger.records().map((record) => record.event)).toStrictEqual([
      "telegram.poller_restarted",
      "telegram.poll_resumed",
    ]);
    controller.abort(stop);
    await expect(run).rejects.toBe(stop);
  });
});
