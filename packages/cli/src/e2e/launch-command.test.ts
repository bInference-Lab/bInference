import {
  createFakeChainDefinition,
  createFakeLaunchpad,
  createFakeLinkLauncher,
  createFakeVenue,
} from "@binference/chain/testing";
import { testAgent as agent, testNowMs } from "@binference/engine/testing";
import { afterEach, describe, expect, it } from "vitest";
import { skeletonCompositions } from "../compose/test-skeleton.js";
import { type ServedSkeleton, serveSkeleton } from "./skeleton-machine.js";
import { createTestMachines, runOn } from "./test-host.js";

const slow = { timeout: 60_000 };
const machines = createTestMachines();
const served: ServedSkeleton[] = [];
const live = (): { readonly signal: AbortSignal } => ({ signal: AbortSignal.timeout(10_000) });

afterEach(async () => {
  await Promise.all(served.splice(0).map(async (skeleton) => skeleton.close()));
  await machines.removeAll();
});

// The fake chain with a launchpad that takes its picture as a link, so a launch uploads nothing.
const fake = createFakeChainDefinition();
const [router] = fake.contracts;
const fakeChain = {
  ...fake,
  contracts: [
    ...fake.contracts,
    Object.assign({}, router, { venue: "fake-curve", address: "0x0000000d" }),
  ],
};
const launcher = createFakeLinkLauncher({
  launchOptions: [{ name: "pictureLink", type: "link" }],
});
const venues = [createFakeVenue(), createFakeLaunchpad({ onCurve: [], launcher })];
// No token a launch makes holds code yet.
const readTokenCode = async (): Promise<boolean> => Promise.resolve(false);
const skeletonOptions = { fakeChain, venues, readTokenCode };
const launch = ["launch", "--venue", "fake-curve", "--name", "Moon", "--symbol", "MOON"];
const picture = ["--set", "pictureLink=https://example.com/moon.png"];

describe.each(skeletonCompositions)("binference launch on the $name composition", (composition) => {
  it(
    "proposes the owner's launch with the first buy and the dollar value typed",
    slow,
    async () => {
      const machine = await machines.create(testNowMs);
      const skeleton = await serveSkeleton(machine, composition, skeletonOptions);
      served.push(skeleton);
      const bought = ["--pair", "TKN", "--first-buy", "1.5", "--first-buy-usd", "250"];
      const ran = await runOn(machine, [...launch, ...picture, ...bought, "--json"]);
      // The skeleton's agent trades on paper, and a launch is live only, so the policy ends it.
      expect([ran.code, ran.stderr]).toStrictEqual([1, ""]);
      const { items } = await skeleton.client.call("intent/list", { agent }, live());
      const [only] = items;
      expect(only?.request).toMatchObject({
        kind: "launchToken",
        venue: "fake-curve",
        image: "none",
        firstBuy: { asset: "fake:1/token:0x0000000a", base: 1_500_000n },
        firstBuyUsdMicros: 250_000_000n,
        venueOptions: { pictureLink: "https://example.com/moon.png" },
      });
      expect(ran.stdout).toContain(`"intent":"${String(only?.intent)}"`);
    },
  );

  it(
    "refuses a dollar value with no first buy before anything reaches the engine",
    slow,
    async () => {
      const machine = await machines.create(testNowMs);
      const skeleton = await serveSkeleton(machine, composition, skeletonOptions);
      served.push(skeleton);
      const ran = await runOn(machine, [
        ...launch,
        ...picture,
        "--pair",
        "TKN",
        "--first-buy-usd",
        "250",
      ]);
      expect([ran.code, ran.stderr]).toStrictEqual([
        1,
        "--first-buy-usd does not take 250: use dollars above 0, such as 250, with --first-buy.\n",
      ]);
      const { items } = await skeleton.client.call("intent/list", { agent }, live());
      expect(items).toStrictEqual([]);
    },
  );
});
