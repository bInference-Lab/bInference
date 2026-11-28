import {
  accountRefSchema,
  assetRefSchema,
  chainRefSchema,
  type DecodedEffect,
  type DraftCall,
  type TokenApproval,
  type TxDraft,
} from "@binference/chain";
import type { LandedStake, StakeRequest, UnbondingPart } from "@binference/chain/staking";
import { createFakeFamily, fakeDraft } from "@binference/chain/testing";
import type { Bps } from "@binference/core";
import { describe, expect, it } from "vitest";
import {
  type ApprovalStep,
  type BuildMismatch,
  checkSteps,
  minOutFloor,
  type PlanStep,
  type TradeBounds,
  type TradeStep,
} from "./build-checks.js";
import { landedMismatch, type LandedMismatch } from "./landed-checks.js";
import { stakeMismatch, type StakePlanStep } from "./stake-checks.js";
import { claimMismatch, planMismatch, receiptMismatch } from "./stake-plan-checks.js";
import {
  testClaimPlan,
  testLandedUnstake,
  testStakeBounds,
  testStakeReceipt,
  testApprovalStep,
  testStakeStep,
  testUnstakePlan,
  testUnstakeRequest,
} from "./test-stake-steps.js";

const nowMs = 1_800_000_000_000;
const wallet = accountRefSchema.parse("fake:1:0x0000000c");
const router = accountRefSchema.parse("fake:1:0x0000000b");
const stranger = accountRefSchema.parse("fake:1:0x0000000e");
const coin = assetRefSchema.parse("fake:1/slip44:1");
const token = assetRefSchema.parse("fake:1/token:0x0000000a");
const other = assetRefSchema.parse("fake:1/token:0x0000000f");

// Sells 500 units of the token for at least 990 units of the coin.
const bounds: TradeBounds = {
  wallet,
  amountIn: { asset: token, base: 500n },
  assetOut: coin,
  nativeAsset: coin,
  contracts: [router],
  minOutBase: 990n,
  latestDeadlineMs: nowMs + 60_000,
  allowsNoDeadline: false,
  family: createFakeFamily(),
};

const effect: DecodedEffect = {
  recipient: wallet,
  amountIn: bounds.amountIn,
  minOut: { asset: coin, base: 990n },
  deadlineMs: nowMs + 60_000,
};

function approvalStep(changes: Partial<TokenApproval> = {}, call: Partial<DraftCall> = {}) {
  const approval = { asset: token, spender: router, amountBase: 500n, ...changes };
  const step: ApprovalStep = {
    kind: "approval",
    draft: fakeDraft(wallet, { to: "0x0000000a", value: 0n, data: "approve" }),
    call: { target: accountRefSchema.parse("fake:1:0x0000000a"), nativeValue: 0n, ...call },
    approval,
  };
  return step;
}

function tradeStep(changes: Partial<DecodedEffect> = {}, call: Partial<DraftCall> = {}) {
  const step: TradeStep = {
    kind: "trade",
    draft: fakeDraft(wallet, { to: "0x0000000b", value: 0n, data: "swap" }),
    call: { target: router, nativeValue: 0n, ...call },
    effect: { ...effect, ...changes },
  };
  return step;
}

function fromStranger(step: PlanStep): PlanStep {
  return { ...step, draft: fakeDraft(stranger, { to: "0x0000000b", value: 0n, data: "swap" }) };
}

describe("build-step checks", () => {
  it("passes an exact approval and a trade call that keeps every term", () => {
    expect(checkSteps([approvalStep(), tradeStep()], bounds)).toStrictEqual({
      ok: true,
      value: effect,
    });
  });

  it("passes a trade call alone, and one whose wallet is written in another case", () => {
    const upper = accountRefSchema.parse("fake:1:0x0000000C");
    expect(checkSteps([tradeStep({ recipient: upper })], bounds)).toStrictEqual({
      ok: true,
      value: { ...effect, recipient: upper },
    });
  });

  it("passes a coin input sent as the call's value", () => {
    const spendCoin = { ...bounds, amountIn: { asset: coin, base: 7n }, assetOut: token };
    const step = tradeStep(
      { amountIn: spendCoin.amountIn, minOut: { asset: token, base: 990n } },
      { nativeValue: 7n },
    );
    expect(checkSteps([step], spendCoin).ok).toBe(true);
  });

  it.each<[string, readonly PlanStep[], BuildMismatch]>([
    ["a step from another account", [fromStranger(tradeStep())], "other_sender"],
    ["no step", [], "step_order"],
    ["an approval alone", [approvalStep()], "step_order"],
    ["the approval after the trade call", [tradeStep(), approvalStep()], "step_order"],
    ["two trade calls", [tradeStep(), tradeStep()], "step_order"],
    ["three steps", [approvalStep(), approvalStep(), tradeStep()], "step_order"],
    [
      "a trade call to an undeclared contract",
      [tradeStep({}, { target: stranger })],
      "undeclared_contract",
    ],
    [
      "an approval to an undeclared spender",
      [approvalStep({ spender: stranger }), tradeStep()],
      "undeclared_contract",
    ],
    [
      "an approval above the input",
      [approvalStep({ amountBase: 501n }), tradeStep()],
      "other_approval",
    ],
    [
      "an approval of another token",
      [approvalStep({ asset: other }), tradeStep()],
      "other_approval",
    ],
    [
      "an approval that sends the coin",
      [approvalStep({}, { nativeValue: 1n }), tradeStep()],
      "other_approval",
    ],
    [
      "a trade call that pays another account",
      [tradeStep({ recipient: stranger })],
      "other_recipient",
    ],
    [
      "a trade call that spends more",
      [tradeStep({ amountIn: { asset: token, base: 501n } })],
      "other_amount",
    ],
    [
      "a trade call that spends another token",
      [tradeStep({ amountIn: { asset: other, base: 500n } })],
      "other_amount",
    ],
    [
      "a token trade call that also sends the coin",
      [tradeStep({}, { nativeValue: 1n })],
      "other_amount",
    ],
    [
      "a minimum out below the policy's",
      [tradeStep({ minOut: { asset: coin, base: 989n } })],
      "low_min_out",
    ],
    [
      "a minimum out in another asset",
      [tradeStep({ minOut: { asset: other, base: 990n } })],
      "low_min_out",
    ],
    ["a deadline past 60 seconds", [tradeStep({ deadlineMs: nowMs + 60_001 })], "late_deadline"],
  ])("refuses %s", (_case, steps, mismatch) => {
    expect(checkSteps(steps, bounds)).toStrictEqual({ ok: false, error: mismatch });
  });

  it.each<[string, Partial<TxDraft>]>([
    ["a draft on another chain", { chain: chainRefSchema.parse("fake:2") }],
    [
      "the same address on another chain",
      fakeDraft(accountRefSchema.parse("fake:2:0x0000000c"), {
        to: "0x0000000b",
        value: 0n,
        data: "swap",
      }),
    ],
  ])("refuses %s as another sender", (_case, changes) => {
    const step = tradeStep();
    const elsewhere: PlanStep = { ...step, draft: { ...step.draft, ...changes } };
    expect(checkSteps([elsewhere], bounds)).toStrictEqual({ ok: false, error: "other_sender" });
  });

  it("refuses a trade call with no deadline from a venue whose calls carry one", () => {
    const { deadlineMs: _deadline, ...untimed } = effect;
    const step: TradeStep = { ...tradeStep(), effect: untimed };
    expect(checkSteps([step], bounds)).toStrictEqual({ ok: false, error: "late_deadline" });
  });

  it("passes a trade call with no deadline from a venue that declares its calls carry none", () => {
    const { deadlineMs: _deadline, ...untimed } = effect;
    const step: TradeStep = { ...tradeStep(), effect: untimed };
    const declared = { ...bounds, allowsNoDeadline: true };
    expect(checkSteps([step], declared)).toStrictEqual({ ok: true, value: untimed });
    expect(checkSteps([tradeStep({ deadlineMs: nowMs + 60_001 })], declared)).toStrictEqual({
      ok: false,
      error: "late_deadline",
    });
  });

  describe("of a venue that pays back what it rounds off (decision 0476)", () => {
    // 1 basis point of a 1,000,000 input is 100.
    const large = { asset: token, base: 1_000_000n };
    const refunding: TradeBounds = { ...bounds, amountIn: large, allowsRoundingRefund: true };
    const selling = (base: bigint) => ({ amountIn: { asset: token, base } });

    it("passes a call that spends up to 1 basis point less, approved exactly what it spends", () => {
      const steps = [approvalStep({ amountBase: 999_900n }), tradeStep(selling(999_900n))];
      expect(checkSteps(steps, refunding)).toStrictEqual({
        ok: true,
        value: { ...effect, ...selling(999_900n) },
      });
    });

    it.each<[string, readonly PlanStep[], BuildMismatch]>([
      ["1 basis point and 1 base unit less", [tradeStep(selling(999_899n))], "other_amount"],
      ["more than the input", [tradeStep(selling(1_000_001n))], "other_amount"],
      [
        "an approval of the input above what the call spends",
        [approvalStep({ amountBase: 1_000_000n }), tradeStep(selling(999_900n))],
        "other_approval",
      ],
    ])("refuses %s", (_name, steps, mismatch) => {
      expect(checkSteps(steps, refunding)).toStrictEqual({ ok: false, error: mismatch });
    });

    it("holds a coin input's value to all that the call spends", () => {
      const coins = { ...refunding, amountIn: { asset: coin, base: 1_000_000n }, assetOut: token };
      const spent = {
        amountIn: { asset: coin, base: 999_950n },
        minOut: { asset: token, base: 990n },
      };
      expect(checkSteps([tradeStep(spent, { nativeValue: 999_950n })], coins).ok).toBe(true);
      expect(checkSteps([tradeStep(spent, { nativeValue: 1_000_000n })], coins)).toStrictEqual({
        ok: false,
        error: "other_amount",
      });
    });

    it("keeps a venue that declares nothing to the exact input", () => {
      const exact = { ...refunding, allowsRoundingRefund: false };
      expect(checkSteps([tradeStep(selling(999_999n))], exact)).toStrictEqual({
        ok: false,
        error: "other_amount",
      });
    });
  });

  it("rounds the policy's minimum out up", () => {
    expect(minOutFloor(2_002n, 50 as Bps)).toBe(1_992n);
    expect(minOutFloor(2_000n, 50 as Bps)).toBe(1_990n);
    expect(minOutFloor(2_000n, 0 as Bps)).toBe(2_000n);
  });
});

const named = (refs: readonly string[]) =>
  testStakeStep({ action: "claim", shares: undefined, parts: 1, refs } as never);
const check = (steps: readonly StakePlanStep[]) =>
  stakeMismatch(steps, testUnstakePlan, testStakeBounds);

describe("build-step checks of a staking move (decision 0327)", () => {
  it("passes the one call that makes the plan's move for the wallet", () => {
    expect(check([testStakeStep()])).toBeUndefined();
  });

  it("holds a live claim whose call names its parts to the plan's own, and a paper one not at all", () => {
    const paper = { ...testClaimPlan, paper: true };
    const asks = [
      stakeMismatch([named(["r:1"])], testClaimPlan, testStakeBounds),
      stakeMismatch([named(["r:2"])], testClaimPlan, testStakeBounds),
      stakeMismatch([named(["0"])], paper, testStakeBounds),
    ];
    expect(asks).toStrictEqual([undefined, "other_stake", undefined]);
  });

  it("passes an unstake's exact approval of its receipt units to a declared spender first (decision 0331)", () => {
    expect(check([testApprovalStep(), testStakeStep()])).toBeUndefined();
    const asks: readonly (readonly [readonly StakePlanStep[], BuildMismatch])[] = [
      [[testStakeStep(), testApprovalStep()], "step_order"],
      [[testApprovalStep()], "step_order"],
      [[testApprovalStep(), testApprovalStep(), testStakeStep()], "step_order"],
      [[testApprovalStep({ spender: stranger }), testStakeStep()], "undeclared_contract"],
      [[testApprovalStep({ amountBase: 11n }), testStakeStep()], "other_approval"],
      [[testApprovalStep({ asset: coin }), testStakeStep()], "other_approval"],
      [[testApprovalStep({}, 1n), testStakeStep()], "other_approval"],
    ];
    expect(asks.map(([steps]) => check(steps))).toStrictEqual(asks.map(([, mismatch]) => mismatch));
    const claim = stakeMismatch(
      [testApprovalStep(), testStakeStep()],
      testClaimPlan,
      testStakeBounds,
    );
    expect(claim).toBe("step_order");
  });

  it("names the first check a call breaks", () => {
    const elsewhere = accountRefSchema.parse("fake:1:0x000000c2");
    const asks: readonly (readonly [readonly StakePlanStep[], BuildMismatch])[] = [
      [[], "step_order"],
      [[testStakeStep(), testStakeStep()], "step_order"],
      [[testStakeStep({}, stranger)], "other_sender"],
      [[testStakeStep({ contract: stranger })], "undeclared_contract"],
      [[testStakeStep({ credits: stranger })], "other_recipient"],
      [[testStakeStep({ shares: 11n })], "other_stake"],
      [[testStakeStep({ validator: elsewhere })], "other_stake"],
      [[testStakeStep({ value: 1n })], "other_stake"],
      [[testStakeStep({ action: "claim", shares: undefined, parts: 1 } as never)], "other_stake"],
    ];
    expect(asks.map(([steps]) => check(steps))).toStrictEqual(asks.map(([, mismatch]) => mismatch));
  });
});

const family = createFakeFamily();
const { wallet: planWallet, validator } = testUnstakePlan;
const unstakeOf = (amount: bigint | "whole"): StakeRequest => ({
  action: "unstake",
  wallet: planWallet,
  validator,
  amount: amount === "whole" ? "whole" : { asset: coin, base: amount },
});
const minted = (base: bigint) => ({ asset: testStakeReceipt, base });
const unitsOf = (base: bigint): StakeRequest => ({
  action: "unstake",
  wallet: planWallet,
  validator,
  amount: { asset: testStakeReceipt, base },
});
const partOf = (ref: string, readyAtMs: number): UnbondingPart => ({
  ref,
  amount: { asset: coin, base: 12n },
  readyAtMs,
});

describe("the venue host's checks of a staking plan (decision 0327)", () => {
  it("holds the plan to the move asked, an unstake to at least its coin or exactly its receipt units", () => {
    const asks: readonly (readonly [StakeRequest, BuildMismatch | undefined])[] = [
      [unstakeOf("whole"), undefined],
      [unstakeOf(12n), undefined],
      [unstakeOf(13n), "short_unstake"],
      [{ action: "claim", wallet: planWallet, validator }, "other_plan"],
      [{ ...unstakeOf("whole"), wallet: stranger }, "other_plan"],
      [{ ...unstakeOf("whole"), validator: stranger }, "other_plan"],
      [unitsOf(10n), undefined],
      [unitsOf(9n), "short_unstake"],
      [unitsOf(11n), "short_unstake"],
    ];
    expect(asks.map(([request]) => planMismatch(testUnstakePlan, request, family))).toStrictEqual(
      asks.map(([, mismatch]) => mismatch),
    );
    const paid = { ...testUnstakePlan, value: { asset: coin, base: 1n } };
    expect(planMismatch(paid, unstakeOf("whole"), family)).toBe("other_plan");
  });

  it("passes a claim only of parts the wallet holds that are ready by its plan and not queued", () => {
    const at = testClaimPlan.plannedAtMs;
    expect(claimMismatch(testClaimPlan, [partOf("r:1", at)])).toBeUndefined();
    expect(claimMismatch(testClaimPlan, [partOf("r:1", at + 1)])).toBe("unready_part");
    expect(claimMismatch(testClaimPlan, [partOf("r:2", at)])).toBe("unready_part");
    expect(claimMismatch({ ...testClaimPlan, parts: [] }, [partOf("r:1", at)])).toBe(
      "unready_part",
    );
    expect(claimMismatch(testUnstakePlan, [])).toBeUndefined();
    const queued = { ...partOf("r:1", at), queued: true as const };
    expect(claimMismatch(testClaimPlan, [queued])).toBe("unready_part");
  });

  it("holds the shares to the validator's receipt token", () => {
    expect(receiptMismatch(testUnstakePlan, testStakeReceipt)).toBeUndefined();
    expect(receiptMismatch(testUnstakePlan, other)).toBe("other_receipt");
    expect(receiptMismatch(testClaimPlan, other)).toBeUndefined();
  });

  it("names the first way a landed move's read-back leaves its plan", () => {
    const landed = testLandedUnstake;
    const request = testUnstakeRequest;
    const asks: readonly (readonly [LandedStake, LandedMismatch | undefined])[] = [
      [landed, undefined],
      [{ ...landed, action: "stake" }, "other_move"],
      [{ ...landed, validator: stranger }, "other_move"],
      [{ ...landed, moved: { asset: other, base: 12n } }, "other_coin"],
      [{ ...landed, shares: { asset: other, base: 10n } }, "other_shares"],
      [{ ...landed, shares: { asset: testStakeReceipt, base: 9n } }, "other_shares"],
      [{ ...landed, request: { ...request, readyAtMs: request.readyAtMs - 1 } }, "other_request"],
      [{ ...landed, request: { ...request, amount: { asset: coin, base: 11n } } }, "other_request"],
      [{ ...landed, claimed: ["r:1"] }, "other_parts"],
    ];
    expect(asks.map(([read]) => landedMismatch(read, testUnstakePlan, family))).toStrictEqual(
      asks.map(([, mismatch]) => mismatch),
    );
    const claimed = { action: "claim", validator, moved: { asset: coin, base: 12n } } as const;
    expect(landedMismatch({ ...claimed, claimed: ["r:1"] }, testClaimPlan, family)).toBeUndefined();
    expect(landedMismatch({ ...claimed, claimed: ["r:2"] }, testClaimPlan, family)).toBe(
      "other_parts",
    );
  });

  it("passes a stake's read-back that minted fewer units than its card promised, and refuses none (decision 0331)", () => {
    const { readyAtMs: _readyAtMs, ...unstake } = testUnstakePlan;
    const plan = {
      ...unstake,
      action: "stake" as const,
      value: { asset: coin, base: 12n },
      shares: minted(10n),
      minShares: minted(9n),
    };
    const stake = { action: "stake", validator, moved: plan.value } as const;
    const reads = [10n, 9n, 8n, 0n].map((base) =>
      landedMismatch({ ...stake, shares: minted(base) }, plan, family),
    );
    expect(reads).toStrictEqual([undefined, undefined, undefined, "other_shares"]);
  });
});
