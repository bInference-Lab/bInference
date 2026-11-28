import { createSecret, type Http, type JsonValue } from "@binference/core";
import {
  createManualClock,
  createMemoryLogger,
  createSeededRandom,
} from "@binference/core/testing";
import { Api } from "grammy";
import { describe, expect, it } from "vitest";
import type { UpdateIntake } from "../ingress/create-telegram-ingress.js";
import { createFakeBotApi, fakeBotToken } from "../testing/fake-bot-api.js";
import { ownerId, textUpdate } from "../testing/update-fixtures.js";
import { pollWorker } from "./open-poll-worker.js";
import { createPollerLeases } from "./poller-leases.js";
import { runPolling } from "./run-polling.js";

// Workers run the TypeScript source, as the store's tests do.
const execArgv = ["--conditions=@binference/source", "--import", "tsx"];
const workerTest = { timeout: 60_000 };
const noop = (): void => undefined;

// The first getUpdates never answers, even when it is aborted: a connection gone silent.
function silentFirstPoll(http: Http): { readonly http: Http; readonly firstPoll: Promise<void> } {
  const polls = { count: 0 };
  let firstPollSent = noop;
  const firstPoll = new Promise<void>((resolve) => {
    firstPollSent = resolve;
  });
  const silent: Http = {
    request: async (request) => {
      if (request.url.endsWith("/getUpdates")) {
        polls.count += 1;
        if (polls.count === 1) {
          firstPollSent();
          return new Promise<never>(noop);
        }
      }
      return http.request(request);
    },
  };
  return { http: silent, firstPoll };
}

describe("runPolling", () => {
  it(
    "polls from a worker, holds the token's lease while it runs and gives it back",
    workerTest,
    async () => {
      const leases = createPollerLeases();
      const received: JsonValue[] = [];
      let secondStored = noop;
      const bothStored = new Promise<void>((resolve) => {
        secondStored = resolve;
      });
      const intake: UpdateIntake = {
        receive: async (update) => {
          received.push(update);
          await Promise.resolve();
          [undefined, undefined, secondStored][received.length]?.();
        },
      };
      const botApi = createFakeBotApi();
      botApi.push(
        textUpdate({ updateId: 1, from: ownerId, text: "one" }),
        textUpdate({ updateId: 2, from: ownerId, text: "two" }),
      );
      const options = {
        worker: pollWorker,
        token: createSecret(fakeBotToken),
        api: new Api(fakeBotToken, { fetch: botApi.fetch }),
        http: botApi.http,
        execArgv,
        leases,
        intake,
        clock: createManualClock(1),
        random: createSeededRandom(1),
        logger: createMemoryLogger({ subsystem: "telegram" }),
      };
      const controller = new AbortController();
      const run = runPolling(options, { signal: controller.signal });
      await bothStored;
      await expect(runPolling(options, { signal: controller.signal })).rejects.toMatchObject({
        code: "telegram.poller_running",
      });
      const reason = new Error("stopped by the test");
      controller.abort(reason);
      await expect(run).rejects.toBe(reason);
      expect(received).toMatchObject([{ update_id: 1 }, { update_id: 2 }]);
      expect(leases.acquire(options.token).ok).toBe(true);
    },
  );

  it(
    "starts polling again after 120 s with no getUpdates answered, and logs the stall once",
    workerTest,
    async () => {
      const botApi = createFakeBotApi();
      const clock = createManualClock(1);
      const logger = createMemoryLogger({ subsystem: "telegram" });
      const { http, firstPoll } = silentFirstPoll(botApi.http);
      let received = noop;
      const update = new Promise<void>((resolve) => {
        received = resolve;
      });
      const intake: UpdateIntake = {
        receive: async () => {
          received();
          await Promise.resolve();
        },
      };
      botApi.push(textUpdate({ updateId: 3, from: ownerId, text: "three" }));
      const controller = new AbortController();
      const run = runPolling(
        {
          worker: pollWorker,
          token: createSecret(fakeBotToken),
          api: new Api(fakeBotToken, { fetch: botApi.fetch }),
          http,
          execArgv,
          leases: createPollerLeases(),
          intake,
          clock,
          random: createSeededRandom(1),
          logger,
        },
        { signal: controller.signal },
      );
      await firstPoll;
      await clock.advance(119_000);
      expect(logger.records().map((record) => record.event)).toStrictEqual([]);
      await clock.advance(31_000);
      const stalled = logger.records().filter((record) => record.event === "telegram.poll_stalled");
      expect(stalled).toHaveLength(1);
      await clock.advance(1_000);
      await update;
      await botApi.idle();
      const reason = new Error("stopped by the test");
      controller.abort(reason);
      await expect(run).rejects.toBe(reason);
      expect(logger.records().map((record) => record.event)).toStrictEqual([
        "telegram.poll_stalled",
        "telegram.poll_resumed",
      ]);
    },
  );
});
