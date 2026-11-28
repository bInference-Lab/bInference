import type { AssetRef, UsdPrice } from "@binference/chain";
import { err } from "@binference/core";
import {
  intentRequestSchema,
  type LaunchTokenRequest,
  launchTermsSchema,
} from "@binference/protocol";
import { describe, expect, it } from "vitest";
import { recheckLaunch } from "../executor/launch-queue-check.js";
import { createStoredIntents } from "../intents/create-stored-intents.js";
import { testCoin } from "../intents/test-intents.js";
import { tokenLaunchQuoteDocument } from "../intents/token-launch-quote.js";
import { testCall, testCallers, type TestEngine } from "../operations/test-engine.js";
import { createPolicyCheck } from "../policy/check-policy.js";
import { proposeIntent, testCardText, testLaunch, testLaunchEngine } from "./test-launches.js";

// The test engine with no USD price at all, and a launchpad that charges no fee, so the first buy
// in the coin is the launch's one outflow and binference cannot price it.
const unpriced = { feeBase: 0n, options: { prices: new Map() } } as const;
const signal = new AbortController().signal;

// A first buy of half a coin, $300 at the coin's price of $600.
const halfCoin: LaunchTokenRequest = {
  ...testLaunch,
  firstBuy: { asset: testCoin, base: 5n * 10n ** 17n },
};

// The wallet queue's recheck of a proposed launch, with the coin's price gone at queue time when
// it had one.
async function recheckOf(test: TestEngine, view: { readonly intent: string }) {
  const { engineOptions } = test;
  const stored = createStoredIntents({
    intents: test.stores.intents,
    agents: test.stores.agents,
    ids: engineOptions.ids,
    publish: () => undefined,
  });
  const snapshot = await stored.snapshot(view.intent as never, { signal });
  if (snapshot === undefined) {
    throw new Error("The launch was not stored.");
  }
  const { custody, wallets, chains } = engineOptions;
  const policy = createPolicyCheck({ prices: engineOptions.prices, clock: test.clock });
  const parts = { custody, wallets, chains, policy, clock: test.clock };
  return {
    quote: tokenLaunchQuoteDocument.decode(snapshot.record.quote ?? null),
    recheck: await recheckLaunch(snapshot, parts, signal),
  };
}

// The owner's launch request as the wire carries it.
type LaunchWire = Readonly<Record<string, unknown>>;

// Owner's values a launch never takes: 0, and one with no first buy.
const { firstBuy: _firstBuy, ...noFirstBuy } = testLaunch;
const badValues: readonly (readonly [string, LaunchTokenRequest])[] = [
  ["a value of 0", { ...testLaunch, firstBuyUsdMicros: 0n }],
  ["a value with no first buy", { ...noFirstBuy, firstBuyUsdMicros: 1n }],
];

// A test engine whose prices a test can take away after the proposal.
async function pricedEngine() {
  const prices = new Map<AssetRef, UsdPrice>([
    [testCoin, { numerator: 600n, denominator: 10n ** 12n }],
  ]);
  return { prices, ...(await testLaunchEngine({ feeBase: 0n, options: { prices } })) };
}

describe("a launch against a pair binference cannot price (decision 0478)", () => {
  it("ends no_price before any upload when the owner gave no dollar value", async () => {
    const { test, launcher } = await testLaunchEngine(unpriced);
    const view = await proposeIntent(test, testLaunch);
    expect([view.state, view.outcome?.reason]).toStrictEqual(["rejected_policy", "no_price"]);
    expect(launcher.uploads()).toStrictEqual([]);
  });

  it("counts the owner's dollar value against the per-trade cap", async () => {
    const { test } = await testLaunchEngine(unpriced);
    const view = await proposeIntent(test, { ...testLaunch, firstBuyUsdMicros: 1_000_000_001n });
    expect([view.state, view.outcome?.reason]).toStrictEqual(["rejected_policy", "per_trade_cap"]);
  });

  it("passes on the owner's value and shows it on the card", async () => {
    const { test } = await testLaunchEngine(unpriced);
    const view = await proposeIntent(test, { ...testLaunch, firstBuyUsdMicros: 40_000_000n });
    expect(view.state).toBe("awaiting_confirmation");
    expect(await testCardText(test, view, "en")).toContain(
      "First buy valued at $40.00 by you: binference has no USD price for FAKE, so your caps count your value",
    );
  });

  it("leaves binference's own price in force for a pair it prices", async () => {
    const { test } = await testLaunchEngine();
    const view = await proposeIntent(test, { ...testLaunch, firstBuyUsdMicros: 1_000_000_001n });
    expect(view.state).toBe("awaiting_confirmation");
    expect((await testCardText(test, view, "en")).join("\n")).not.toContain("valued at");
  });

  it.each(badValues)("refuses %s before anything is stored", async (_name, request) => {
    const { test, launcher } = await testLaunchEngine(unpriced);
    const answer = await test.engine.handlers["intent/propose"](testCall(request, testCallers.cli));
    expect(answer).toStrictEqual(err("protocol.bad_args"));
    expect(launcher.uploads()).toStrictEqual([]);
  });

  it("takes the owner's value on the owner's launch request, and never on an agent's draft", () => {
    const owned = intentRequestSchema.safeEncode({ ...testLaunch, firstBuyUsdMicros: 40_000_000n });
    const { kind: _kind, agent: _agent, image: _image, ...terms } = owned.data as LaunchWire;
    expect(owned.success).toBe(true);
    expect(launchTermsSchema.safeParse(terms).success).toBe(false);
  });
});

describe("the wallet queue's recheck of a launch the owner valued (decision 0478)", () => {
  it("counts the owner's value the card showed while the pair still has no price", async () => {
    const { test } = await testLaunchEngine(unpriced);
    const view = await proposeIntent(test, { ...halfCoin, firstBuyUsdMicros: 40_000_000n });
    const { quote, recheck } = await recheckOf(test, view);
    expect(quote.firstBuy?.ownerUsdMicros).toBe(40_000_000n);
    expect(recheck.hasPassed).toBe(true);
  });

  it("refuses a launch whose card showed binference's price once the pair has none", async () => {
    const { test, prices } = await pricedEngine();
    const view = await proposeIntent(test, { ...halfCoin, firstBuyUsdMicros: 1n });
    expect((await testCardText(test, view, "en")).join("\n")).not.toContain("valued at");
    prices.delete(testCoin);
    const { quote, recheck } = await recheckOf(test, view);
    expect(quote.firstBuy?.ownerUsdMicros).toBeUndefined();
    expect(recheck.hasPassed).toBe(false);
  });
});
