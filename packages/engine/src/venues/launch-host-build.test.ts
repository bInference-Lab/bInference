import { accountRefSchema, assetRefSchema, type LaunchBuildRefused } from "@binference/chain";
import { createFakeLauncher, createFakeLaunchpad } from "@binference/chain/testing";
import { createManualClock } from "@binference/core/testing";
import { describe, expect, it } from "vitest";
import { testNowMs } from "../intents/test-intents.js";
import { testChains } from "../operations/test-engine.js";
import type { HostedLaunch } from "./launch-calls.js";
import { createLaunchHost } from "./launch-host.js";

const pad = "fake-curve";
const coin = assetRefSchema.parse("fake:1/slip44:1");
const live = { signal: new AbortController().signal };
const launch: HostedLaunch = {
  venue: pad,
  wallet: accountRefSchema.parse("fake:1:0x0000000c"),
  name: "Moon Cat",
  symbol: "MCAT",
  pair: coin,
  settings: [],
};
const upload = {
  quote: { fee: { asset: coin, base: 2_000n }, tokenDecimals: 18 },
  metadataUri: "ipfs://fake-1",
};

// The launch host over one launchpad whose build answers as `buildLaunch` does.
function hostOver(buildLaunch: () => Promise<LaunchBuildRefused>) {
  const launcher = { ...createFakeLauncher(), buildLaunch };
  return createLaunchHost({
    venues: [createFakeLaunchpad({ onCurve: [], launcher })],
    chains: testChains([pad]),
    clock: createManualClock(testNowMs),
    callTimeoutMs: 1_000,
  });
}

describe("the launch host's build of a launch the launchpad refuses", () => {
  it("names the refusal the launchpad gives, and counts one no list holds as down", async () => {
    const named = { refused: "raise_moved" } as const;
    const unlisted = { refused: "raise_gone" } as unknown as LaunchBuildRefused;
    const answers = await Promise.all(
      [named, unlisted].map(async (answer) =>
        hostOver(async () => Promise.resolve(answer)).build(launch, upload, live),
      ),
    );
    expect(answers).toStrictEqual([
      { ok: false, error: "raise_moved" },
      { ok: false, error: "venue_down" },
    ]);
  });
});
