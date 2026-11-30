import {
  accountRefSchema,
  type AssetTransfer,
  assetRefSchema,
  type SimulatedStep,
} from "@binference/chain";
import { createFakeFamily } from "@binference/chain/testing";
import { describe, expect, it } from "vitest";
import { checkLaunchEffects, type LaunchEffectBounds } from "./check-launch-effects.js";

const wallet = accountRefSchema.parse("fake:1:0x0000000c");
const pad = accountRefSchema.parse("fake:1:0x0000000d");
const coin = assetRefSchema.parse("fake:1/slip44:1");
const usd = assetRefSchema.parse("fake:1/token:0x0000000a");
const token = assetRefSchema.parse("fake:1/token:0x000000e1");

const bounds: LaunchEffectBounds = {
  wallet,
  nativeAsset: coin,
  fee: { asset: coin, base: 2_000n },
  firstBuy: { asset: coin, base: 50n },
  token,
  minOutBase: 49_500n,
  approvals: [],
  family: createFakeFamily(),
};

const out = (asset = coin, base = 2_050n): AssetTransfer => ({
  from: wallet,
  to: pad,
  amount: { asset, base },
});
const got = (base = 50_000n, asset = token): AssetTransfer => ({
  from: pad,
  to: wallet,
  amount: { asset, base },
});

function stepOf(transfers: readonly AssetTransfer[]): SimulatedStep {
  return { status: "success", gasUsed: 21_000n, transfers, approvals: [] };
}

describe("the simulation check of a token launch", () => {
  it("passes a create call that spends the fee and the buy and gets the token", () => {
    expect(checkLaunchEffects([stepOf([out(), got()])], bounds)).toStrictEqual({
      ok: true,
      value: {
        spent: [{ asset: coin, base: 2_050n }],
        received: [{ asset: token, base: 50_000n }],
      },
    });
  });

  it("passes a token first buy that spends its token and the fee in the coin", () => {
    const tokenBuy = { ...bounds, firstBuy: { asset: usd, base: 7n } };
    const steps = [stepOf([out(coin, 2_000n), out(usd, 7n), got()])];
    expect(checkLaunchEffects(steps, tokenBuy)).toMatchObject({ ok: true });
  });

  it.each<[string, readonly SimulatedStep[], string]>([
    [
      "a reverted step",
      [{ status: "reverted", gasUsed: 0n, transfers: [], approvals: [] }],
      "reverted",
    ],
    ["a bigger spend", [stepOf([out(coin, 2_051n), got()])], "other_amount"],
    ["a launch whose fee never left the wallet", [stepOf([got()])], "other_amount"],
    ["less of the token than its minimum", [stepOf([out(), got(49_499n)])], "low_out"],
    ["another token in the wallet", [stepOf([out(), got(), got(1n, usd)])], "other_asset"],
  ])("refuses %s", (_case, steps, error) => {
    expect(checkLaunchEffects(steps, bounds)).toStrictEqual({ ok: false, error });
  });

  it("refuses an allowance the plan does not grant", () => {
    const approvals = [{ owner: wallet, spender: pad, amount: { asset: usd, base: 1n } }];
    const steps: SimulatedStep[] = [{ ...stepOf([out(), got()]), approvals }];
    expect(checkLaunchEffects(steps, bounds)).toStrictEqual({ ok: false, error: "other_approval" });
  });

  it("spends only the fee, and gets nothing, with no first buy", () => {
    const { firstBuy: _buy, minOutBase: _min, ...noBuy } = bounds;
    expect(checkLaunchEffects([stepOf([out(coin, 2_000n)])], noBuy)).toStrictEqual({
      ok: true,
      value: { spent: [{ asset: coin, base: 2_000n }], received: [] },
    });
  });

  describe("with a token first buy and its planned approval", () => {
    const granted = {
      ...bounds,
      firstBuy: { asset: usd, base: 7n },
      approvals: [{ asset: usd, spender: pad, amountBase: 7n }],
    };
    const steps = (spender = pad, base = 7n): SimulatedStep[] => [
      {
        ...stepOf([out(coin, 2_000n), out(usd, 7n), got()]),
        approvals: [{ owner: wallet, spender, amount: { asset: usd, base } }],
      },
    ];

    it("passes an allowance on the buy's spend, up to it, for the spender the plan names", () => {
      expect(checkLaunchEffects(steps(), granted)).toMatchObject({ ok: true });
    });

    it("refuses an allowance above the buy's spend", () => {
      expect(checkLaunchEffects(steps(pad, 8n), granted)).toStrictEqual({
        ok: false,
        error: "other_approval",
      });
    });

    it("refuses an allowance on the buy's spend for a spender the plan does not name", () => {
      expect(checkLaunchEffects(steps(wallet), granted)).toStrictEqual({
        ok: false,
        error: "other_approval",
      });
    });
  });

  it("passes a first buy with no minimum that got none of the token, and says so", () => {
    const { minOutBase: _min, ...noMin } = bounds;
    expect(checkLaunchEffects([stepOf([out()])], noMin)).toStrictEqual({
      ok: true,
      value: { spent: [{ asset: coin, base: 2_050n }], received: [{ asset: token, base: 0n }] },
    });
  });

  describe("from a launchpad that pays back what it rounds off", () => {
    const rounding = {
      ...bounds,
      firstBuy: { asset: coin, base: 1_000_000n },
      refundsRounding: true,
    };
    const spending = (base: bigint) => [stepOf([out(coin, base), got()])];

    it("passes a first buy that rounds off up to 1 basis point, and gives what left", () => {
      expect(checkLaunchEffects(spending(1_001_996n), rounding)).toStrictEqual({
        ok: true,
        value: {
          spent: [{ asset: coin, base: 1_001_996n }],
          received: [{ asset: token, base: 50_000n }],
        },
      });
    });

    it.each<[string, bigint]>([
      ["more than 1 basis point of the first buy less", 1_001_899n],
      ["more than the fee and the first buy", 1_002_001n],
    ])("refuses a spend %s", (_case, base) => {
      expect(checkLaunchEffects(spending(base), rounding)).toStrictEqual({
        ok: false,
        error: "other_amount",
      });
    });

    it("keeps the fee exact with no first buy", () => {
      const { firstBuy: _buy, minOutBase: _min, ...noBuy } = rounding;
      expect(checkLaunchEffects([stepOf([out(coin, 1_999n)])], noBuy)).toStrictEqual({
        ok: false,
        error: "other_amount",
      });
    });

    it("keeps the coin's fee exact beside a token first buy", () => {
      const tokenBuy = { ...rounding, firstBuy: { asset: usd, base: 1_000_000n } };
      const steps = [stepOf([out(coin, 1_999n), out(usd, 999_999n), got()])];
      expect(checkLaunchEffects(steps, tokenBuy)).toStrictEqual({
        ok: false,
        error: "other_amount",
      });
    });

    it("passes a token first buy that rounds off its token", () => {
      const tokenBuy = { ...rounding, firstBuy: { asset: usd, base: 1_000_000n } };
      const steps = [stepOf([out(coin, 2_000n), out(usd, 999_999n), got()])];
      expect(checkLaunchEffects(steps, tokenBuy)).toMatchObject({ ok: true });
    });

    // A lock of the token's address pays the whole fee before the create call (decision 0480):
    // the rounding is judged on what both steps spent, the split on their built values.
    it.each<[string, { readonly lock: bigint; readonly buy: bigint }, boolean]>([
      [
        "the fee in full and the first buy less its rounding",
        { lock: 2_000n, buy: 999_996n },
        true,
      ],
      ["a spend short by more than the rounding", { lock: 1_899n, buy: 1_000_000n }, false],
    ])("holds a lock and a create call to %s", (_case, paid, passes) => {
      const steps = [stepOf([out(coin, paid.lock)]), stepOf([out(coin, paid.buy), got()])];
      expect(checkLaunchEffects(steps, rounding).ok).toBe(passes);
    });
  });

  it("refuses a first buy that rounds off from a launchpad that never declared it", () => {
    const exact = { ...bounds, firstBuy: { asset: coin, base: 1_000_000n } };
    expect(checkLaunchEffects([stepOf([out(coin, 1_001_996n), got()])], exact)).toStrictEqual({
      ok: false,
      error: "other_amount",
    });
  });
});
