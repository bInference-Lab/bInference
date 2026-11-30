import { describe, expect, it } from "vitest";
import { testCall, testCallers } from "../operations/test-engine.js";
import { type Launching, testLaunch, testLaunchEngine } from "./test-launches.js";

// A simulator that runs once the test lets it, and tells when the first follow reached it.
function heldSimulator() {
  const held = { release: (): void => undefined, reached: (): void => undefined };
  const released = new Promise<void>((resolve) => {
    held.release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    held.reached = resolve;
  });
  const simulator: NonNullable<Launching["simulator"]> = (real) => ({
    simulate: async (drafts, call) => {
      held.reached();
      await released;
      return real.simulate(drafts, call);
    },
  });
  return { simulator, release: () => held.release(), reached };
}

describe("a launch's proposal while its upload goes on", () => {
  it("answers 15 s after it began, and the launch goes on to its card after", async () => {
    const held = heldSimulator();
    const { test } = await testLaunchEngine({ simulator: held.simulator });
    const answer = test.engine.handlers["intent/propose"](testCall(testLaunch, testCallers.cli));
    await held.reached;
    await test.clock.advance(15_000);
    await expect(answer).resolves.toMatchObject({ ok: true, value: { state: "assessed" } });
    held.release();
    await test.engine.launchUploads.idle();
    const listed = await test.stores.intents.list(
      { states: ["awaiting_confirmation"], limit: 5 },
      { signal: new AbortController().signal },
    );
    expect(listed.map((record) => record.kind)).toStrictEqual(["launchToken"]);
  });
});
