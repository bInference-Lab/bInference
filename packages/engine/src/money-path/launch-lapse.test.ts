import { launchUploadRefusals } from "@binference/chain";
import { describe, expect, it } from "vitest";
import { testNowMs } from "../intents/test-intents.js";
import { isLapsing, isPastCardClose } from "./launch-lapse.js";
import { proposeIntent, testLaunchEngine } from "./test-launches.js";

// A launchpad whose API signs the create call for a short time (decision 0479), and names why it
// refused an upload (decision 0477).
describe("a launch whose launchpad's API signs its create call", () => {
  it("opens its card closing 20 s before the call lapses", async () => {
    const { test } = await testLaunchEngine({ api: { lapsesAtMs: testNowMs + 80_000 } });
    const view = await proposeIntent(test);
    expect([view.state, view.card?.expiresAt]).toStrictEqual([
      "awaiting_confirmation",
      testNowMs + 60_000,
    ]);
  });

  it("ends create_lapsing before its card when under 30 s would be left to confirm", async () => {
    const { test } = await testLaunchEngine({ api: { lapsesAtMs: testNowMs + 49_999 } });
    const view = await proposeIntent(test);
    expect([view.state, view.outcome?.reason]).toStrictEqual(["failed_check", "create_lapsing"]);
  });

  it("refuses a call that says it lapses more than 100 s from now, or already lapsed", async () => {
    const late = await testLaunchEngine({ api: { lapsesAtMs: testNowMs + 100_001 } });
    const past = await testLaunchEngine({ api: { lapsesAtMs: testNowMs } });
    const views = [await proposeIntent(late.test), await proposeIntent(past.test)];
    expect(views.map((view) => [view.state, view.outcome?.reason])).toStrictEqual([
      ["failed_check", "decode_mismatch"],
      ["failed_check", "decode_mismatch"],
    ]);
  });

  it("ends raise_moved before its card, told in its own words, when the build is refused", async () => {
    const { test } = await testLaunchEngine({ api: { refusesBuild: "raise_moved" } });
    const view = await proposeIntent(test);
    expect([view.state, view.outcome?.reason]).toStrictEqual(["failed_check", "raise_moved"]);
    const stops = test.pushes.filter((push) => JSON.stringify(push).includes("launchStopped"));
    expect(stops.map((push) => JSON.stringify(push))).toStrictEqual([
      expect.stringMatching(/"private":"told".*"why":\{"key":"reason\.raise_moved"/),
    ]);
  });

  it.each(launchUploadRefusals)(
    "ends failed_check with %s when the launchpad's API refuses the upload",
    async (refused) => {
      const { test, launcher } = await testLaunchEngine({ api: { refusesUpload: refused } });
      const view = await proposeIntent(test);
      expect([view.state, view.outcome?.reason]).toStrictEqual(["failed_check", refused]);
      expect(launcher.uploads()).toStrictEqual([]);
    },
  );

  it("lets the wallet queue sign only before the card's close", () => {
    const lapse = testNowMs + 90_000;
    expect([
      isPastCardClose(lapse, lapse - 20_001),
      isPastCardClose(lapse, lapse - 20_000),
      isPastCardClose(undefined, lapse),
      isLapsing(lapse, lapse - 50_000),
      isLapsing(lapse, lapse - 49_999),
      isLapsing(undefined, lapse),
    ]).toStrictEqual([false, true, false, false, true, false]);
  });
});
