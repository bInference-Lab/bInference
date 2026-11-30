import type { Id } from "@binference/core";
import { createMemoryLogger } from "@binference/core/testing";
import type { IntentView } from "@binference/protocol";
import { describe, expect, it } from "vitest";
import type { ExecutorParts } from "../executor/executor-run.js";
import { expireIfLapsed, reopenIfFeeLapsed } from "../executor/expire-lapsed.js";
import { createStoredIntents } from "../intents/create-stored-intents.js";
import { createIntentStateMachine } from "../intents/state-machine.js";
import { testNowMs } from "../intents/test-intents.js";
import { testCall, testCallers, type TestEngine } from "../operations/test-engine.js";
import type { EnginePush } from "../pushes/engine-push.js";
import { type Launching, proposeIntent, testLaunch, testLaunchEngine } from "./test-launches.js";

// A launch whose launchpad's API signed its create call to lapse 80 seconds from now: its card
// closes 20 seconds before, at 60 seconds (decision 0479).
const lapsesAtMs = testNowMs + 80_000;
const signal = new AbortController().signal;

async function stateOf(test: TestEngine, view: IntentView): Promise<readonly unknown[]> {
  const read = await test.engine.handlers["intent/get"](
    testCall({ intent: view.intent }, testCallers.cli),
  );
  const shown = read.ok ? read.value : view;
  return [shown.state, shown.outcome?.reason, shown.card?.expiresAt];
}

const stopNotices = (test: TestEngine) =>
  test.pushes.filter(
    (push) => push.kind === "notice/new" && JSON.stringify(push).includes("launchStopped"),
  );

// A simulator whose node goes away on its first run, as a stop part way to a card does.
const failingOnce: NonNullable<Launching["simulator"]> = (real) => {
  const calls = { count: 0 };
  return {
    simulate: async (drafts, call) => {
      calls.count += 1;
      return calls.count === 1
        ? Promise.reject(new Error("The node went away."))
        : real.simulate(drafts, call);
    },
  };
};

describe("a launch whose card a late pin check would open", () => {
  it("opens it while 30 s are left to confirm it, closing 20 s before the lapse", async () => {
    const { test } = await testLaunchEngine({ api: { lapsesAtMs }, pin: { pinnedAfterReads: 2 } });
    const view = await proposeIntent(test);
    await test.clock.advance(30_000);
    await test.engine.checkPins({ signal });
    await expect(stateOf(test, view)).resolves.toStrictEqual([
      "awaiting_confirmation",
      undefined,
      testNowMs + 60_000,
    ]);
  });

  it("ends create_lapsing with its notice once under 30 s would be left", async () => {
    const { test } = await testLaunchEngine({ api: { lapsesAtMs }, pin: { pinnedAfterReads: 2 } });
    const view = await proposeIntent(test);
    await test.clock.advance(30_001);
    await test.engine.checkPins({ signal });
    await expect(stateOf(test, view)).resolves.toStrictEqual([
      "failed_check",
      "create_lapsing",
      undefined,
    ]);
    // The notice tells it in the reason's own words, which name the next step (decision 0479).
    expect(stopNotices(test).map((push) => JSON.stringify(push))).toStrictEqual([
      expect.stringMatching(/"private":"told".*"why":\{"key":"reason\.create_lapsing"/),
    ]);
  });

  it("ends create_lapsing, never a simulation failure, when a stop left it past its lapse", async () => {
    const { test } = await testLaunchEngine({ api: { lapsesAtMs }, simulator: failingOnce });
    const view = await proposeIntent(test);
    expect(view.state).toBe("assessed");
    await test.clock.advance(90_000);
    await test.engine.checkPins({ signal });
    await expect(stateOf(test, view)).resolves.toStrictEqual([
      "failed_check",
      "create_lapsing",
      undefined,
    ]);
  });

  it("ends create_lapsing when its simulation outlasts what was left of the card", async () => {
    const slow = { advance: async (): Promise<void> => Promise.resolve() };
    const simulator: NonNullable<Launching["simulator"]> = (real) => ({
      simulate: async (drafts, call) => {
        await slow.advance();
        return real.simulate(drafts, call);
      },
    });
    const { test } = await testLaunchEngine({ api: { lapsesAtMs }, simulator });
    slow.advance = async () => test.clock.advance(30_001);
    // The proposal answers at 15 s while the slow simulation goes on, then the launch ends.
    const view = await proposeIntent(test);
    await test.engine.launchUploads.idle();
    await expect(stateOf(test, view)).resolves.toStrictEqual([
      "failed_check",
      "create_lapsing",
      undefined,
    ]);
  });
});

// The executor's parts the fee wait and the lapse read, over the test engine's stores, and what
// they published.
function executorPartsOf(test: TestEngine) {
  const pushes: EnginePush[] = [];
  const { engineOptions, stores, clock } = test;
  const stored = createStoredIntents({
    intents: stores.intents,
    agents: stores.agents,
    ids: engineOptions.ids,
    publish: () => undefined,
  });
  const machine = createIntentStateMachine({ clock });
  const log = createMemoryLogger({ subsystem: "engine" });
  const publish = (push: EnginePush) => pushes.push(push);
  const parts = { stored, machine, clock, log, publish } as unknown as ExecutorParts;
  return { parts, pushes };
}

async function confirmedLaunch(): Promise<{
  readonly test: TestEngine;
  readonly view: IntentView;
}> {
  const { test } = await testLaunchEngine({ api: { lapsesAtMs } });
  const view = await proposeIntent(test);
  const tap = { intent: view.intent, card: view.card?.card as Id<"crd">, cardVersion: 1 };
  const confirmed = await test.engine.handlers["intent/confirm"](testCall(tap, testCallers.cli));
  expect(confirmed).toMatchObject({ ok: true, value: { state: "confirmed" } });
  return { test, view };
}

describe("a confirmed launch whose create call lapses", () => {
  it("ends create_lapsing with its notice, never a new card, when its fee wait ends", async () => {
    const { test, view } = await confirmedLaunch();
    const { parts, pushes } = executorPartsOf(test);
    await expect(reopenIfFeeLapsed(parts, view.intent, signal)).resolves.toBe(true);
    await test.clock.advance(60_000);
    await expect(reopenIfFeeLapsed(parts, view.intent, signal)).resolves.toBe(false);
    await expect(stateOf(test, view)).resolves.toStrictEqual([
      "failed_check",
      "create_lapsing",
      testNowMs + 60_000,
    ]);
    expect(pushes.map((push) => JSON.stringify(push))).toStrictEqual([
      expect.stringContaining('"key":"notice.launchStopped"'),
    ]);
    // The agent's next launch is not held behind it (decision 0240).
    const next = await test.engine.handlers["intent/propose"](
      testCall(testLaunch, testCallers.cli),
    );
    expect(next).toMatchObject({ ok: true });
  });

  it("expires with a launch's words when the queue held it to its card's close", async () => {
    const { test, view } = await confirmedLaunch();
    const { parts, pushes } = executorPartsOf(test);
    await test.clock.advance(60_000);
    await expect(expireIfLapsed(parts, view.intent, signal)).resolves.toBe(false);
    await expect(stateOf(test, view)).resolves.toStrictEqual([
      "expired",
      undefined,
      testNowMs + 60_000,
    ]);
    expect(pushes.map((push) => JSON.stringify(push))).toStrictEqual([
      expect.stringContaining('"values":{"kind":"launch"}'),
    ]);
  });
});
