import {
  type AccountRef,
  type Amount,
  chainRefSchema,
  type SimulatedStep,
} from "@binference/chain";
import { createFakeTxSimulator } from "@binference/chain/testing";
import { bpsSchema, type Id } from "@binference/core";
import { createManualClock } from "@binference/core/testing";
import {
  createLaunchHost,
  createVenueHost,
  type TradePlan,
  type VenueHost,
  type VenueTrade,
} from "@binference/engine";
import { createSimulationCheck } from "@binference/engine/simulation";
import {
  bnb,
  fixedClock,
  fourmemeApiFake,
  fourmemeContracts,
  launchSimulator,
  launchVenueOver,
  migratedToken,
  plainToken,
  recordedWallet,
  scriptedManager,
  venueOver,
} from "@binference/fourmeme/testing";
import { describe, expect, it } from "vitest";
import { selfHostedChains } from "./open-engine-parts.js";

const live = (): { readonly signal: AbortSignal } => ({ signal: new AbortController().signal });
const million = 10n ** 24n;
const tenth = 10n ** 17n;
const nowMs = 1_800_000_000_000;
const bsc = chainRefSchema.parse("eip155:56");
const intent = "int_0190f1c2-3a4b-7c5d-8e6f-000000000472" as Id<"int">;
const manager = fourmemeContracts["token-manager-2"] as AccountRef;

function hostOverManager() {
  return createVenueHost({
    venues: [venueOver(scriptedManager())],
    chains: selfHostedChains(),
    clock: createManualClock(nowMs),
    callTimeoutMs: 5_000,
  });
}

function tradeOf(amountIn: VenueTrade["amountIn"], assetOut: VenueTrade["assetOut"]): VenueTrade {
  return {
    venue: "fourmeme",
    wallet: recordedWallet,
    amountIn,
    assetOut,
    maxSlippageBps: bpsSchema.parse(100),
  };
}

// The quote and steps the money path builds from a host's plan, as a card shows them.
function builtOf(trade: VenueTrade, plan: TradePlan) {
  const quote = {
    route: [{ venue: plan.venue, shareBps: bpsSchema.parse(10_000) }],
    amountIn: trade.amountIn,
    expectedOut: plan.quote.expectedOut,
    minOut: { asset: trade.assetOut, base: plan.terms.minOutBase ?? 0n },
    priceImpactBps: plan.quote.priceImpactBps,
    gas: { asset: bnb, base: 0n },
    quotedAt: plan.terms.quotedAtMs,
    expiresAt: plan.terms.quotedAtMs + 60_000,
  };
  return { quote, steps: plan.steps.map(({ draft }) => draft) };
}

const moved = (from: AccountRef, to: AccountRef, amount: Amount) => ({ from, to, amount });
const stepOf = (step: Partial<SimulatedStep>): SimulatedStep => ({
  status: "success",
  gasUsed: 100_000n,
  transfers: [],
  approvals: [],
  ...step,
});

// What the chain does with the plan's steps: a buy sends its funds and gets `refund` of them back
// with the tokens it quoted; a sale's approval allows what it sells, which buys the quoted coin.
function simulated(plan: TradePlan, trade: VenueTrade, refund: bigint) {
  const { amountIn } = trade;
  const out = plan.quote.expectedOut;
  const isBuy = amountIn.asset === bnb;
  const sold = { asset: amountIn.asset, base: million };
  const steps = isBuy
    ? [
        stepOf({
          transfers: [
            moved(recordedWallet, manager, amountIn),
            moved(manager, recordedWallet, { asset: bnb, base: refund }),
            moved(manager, recordedWallet, out),
          ],
        }),
      ]
    : [
        stepOf({ approvals: [{ owner: recordedWallet, spender: manager, amount: sold }] }),
        stepOf({
          transfers: [moved(recordedWallet, manager, sold), moved(manager, recordedWallet, out)],
        }),
      ];
  return createFakeTxSimulator(
    new Map(plan.steps.map(({ draft }, place) => [draft.payload, steps[place] ?? stepOf({})])),
  );
}

// Plans the trade on the host over the recorded answers, then simulates it as the money path
// does, with the host saying which venue pays back what it rounds off.
async function simulate(trade: VenueTrade, refund = 0n) {
  const host: VenueHost = hostOverManager();
  const planned = await host.plan(trade, live());
  if (!planned.ok) {
    throw new Error(`The recorded answers gave no plan: ${planned.error}.`);
  }
  const check = createSimulationCheck({
    simulator: simulated(planned.value, trade, refund),
    chains: selfHostedChains(),
    clock: createManualClock(nowMs),
    venues: host,
  });
  return check.simulate(intent, builtOf(trade, planned.value), live());
}

describe("the fourmeme launchpad in the self-hosted venue host", () => {
  it("passes every build-step check on a recorded BNB buy, with no deadline", async () => {
    const trade = tradeOf({ asset: bnb, base: 10n ** 17n }, plainToken);
    const plan = await hostOverManager().plan(trade, live());
    expect(plan).toMatchObject({
      ok: true,
      value: {
        venue: "fourmeme",
        steps: [{ kind: "trade", effect: { recipient: recordedWallet, amountIn: trade.amountIn } }],
      },
    });
    expect(plan).not.toHaveProperty("value.steps.0.effect.deadlineMs");
  });

  it("passes a sale of an input that is no whole gwei, selling and approving it aligned down (decision 0476)", async () => {
    const amountIn = { asset: plainToken, base: million + 999_999_999n };
    await expect(hostOverManager().plan(tradeOf(amountIn, bnb), live())).resolves.toMatchObject({
      ok: true,
      value: {
        steps: [
          { kind: "approval", approval: { asset: plainToken, amountBase: million } },
          { kind: "trade", effect: { amountIn: { asset: plainToken, base: million } } },
        ],
      },
    });
  });

  it("finds a curve token on its launchpad, and a migrated one nowhere", async () => {
    const host = hostOverManager();
    await expect(host.curves(plainToken, live())).resolves.toStrictEqual({
      ok: true,
      value: [{ launchpad: "fourmeme", quoteAsset: bnb }],
    });
    await expect(host.curves(migratedToken, live())).resolves.toStrictEqual({
      ok: true,
      value: [],
    });
  });

  it("simulates a recorded BNB buy that pays back what it rounds off, spending what it measured (decision 0476)", async () => {
    const trade = tradeOf({ asset: bnb, base: tenth }, plainToken);
    await expect(simulate(trade, 8n)).resolves.toMatchObject({
      ok: true,
      value: { spent: [{ asset: bnb, base: tenth - 8n }] },
    });
    await expect(simulate(trade, tenth / 5_000n)).resolves.toStrictEqual({
      ok: false,
      error: "effects_differ",
    });
  });

  it("simulates a recorded sale of an input that is no whole gwei, which sells it aligned down", async () => {
    const amountIn = { asset: plainToken, base: million + 999_999_999n };
    await expect(simulate(tradeOf(amountIn, bnb))).resolves.toMatchObject({
      ok: true,
      value: { spent: [{ asset: plainToken, base: million }] },
    });
  });

  it("is hosted as a launchpad on BSC that uploads, signs in, lapses and creates from a launch wallet alone", () => {
    const clock = fixedClock();
    const venue = launchVenueOver({
      http: fourmemeApiFake(clock),
      clock,
      simulator: launchSimulator(),
    });
    const host = createLaunchHost({
      venues: [venue],
      chains: selfHostedChains(),
      clock: createManualClock(nowMs),
      callTimeoutMs: 5_000,
    });
    const taxed = {
      buyTaxBps: 300,
      sellTaxBps: 300,
      burnShareBps: 10_000,
    };
    expect(host.settingsOf("fourmeme", bsc, { label: "ai" })).toMatchObject({ ok: true });
    expect(host.settingsOf("fourmeme", bsc, taxed)).toMatchObject({ ok: true });
    expect(host.settingsOf("fourmeme", bsc, { ...taxed, burnShareBps: 9_000 })).toStrictEqual({
      ok: false,
      error: "tax_shares",
    });
    expect([host.picturePlace("fourmeme"), host.cardWarnings("fourmeme")]).toStrictEqual([
      "upload",
      ["signatureLapses"],
    ]);
    const names = host.launchWalletCalls("fourmeme").map((abi) => JSON.stringify(abi));
    expect(names.map((abi) => /"name":"(\w+)"/u.exec(abi)?.[1])).toStrictEqual(["createToken"]);
  });
});
