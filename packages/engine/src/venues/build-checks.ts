import {
  type AccountRef,
  accountRefParts,
  type Amount,
  type AssetRef,
  type ChainFamily,
  type DecodedEffect,
  type DraftCall,
  isSameAccount,
  type TokenApproval,
  type TxDraft,
} from "@binference/chain";
import { type Bps, bpsPerWhole, err, mulDiv, ok, type Result } from "@binference/core";
import { spendsWithinRoundingRefund } from "../simulation/rounding-refund.js";

/**
 * Why the venue host refused what a venue quoted or built (ARCHITECTURE.md section 7, step 3).
 * The intent stores `decode_mismatch`; the mismatch names the check that failed. `other_launch` is
 * a launch's create call that makes another token, or names other words, metadata, pair or fee;
 * `other_settings` one that writes a launchpad setting other than the card shows, or leaves one
 * out (decision 0238). `other_stake` is a staking call that makes another move than its plan:
 * another action, validator, coin, share count or claim count (decision 0327). For a staking plan
 * (decision 0327): `other_plan` is a plan of another move than asked, another action, wallet,
 * validator, mode or coin; `short_unstake` an unstake that takes out less than its amount;
 * `unready_part` a claim of a part the wallet does not hold or that is not ready at the plan's
 * time; `other_receipt` a plan whose shares are not the validator's receipt token.
 */
export const buildMismatches = [
  "quote_mismatch",
  "unreadable_step",
  "other_sender",
  "step_order",
  "undeclared_contract",
  "other_approval",
  "other_recipient",
  "other_amount",
  "low_min_out",
  "late_deadline",
  "other_launch",
  "lapse_unread",
  "other_settings",
  "other_stake",
  "other_plan",
  "short_unstake",
  "unready_part",
  "other_receipt",
] as const;

/** A check of the venue host that what a venue built failed. */
export type BuildMismatch = (typeof buildMismatches)[number];

/** A token approval step: the chain family read the approval from the draft's bytes. */
export interface ApprovalStep {
  readonly kind: "approval";
  /** The host's own copy of the draft the venue built. */
  readonly draft: TxDraft;
  readonly call: DraftCall;
  readonly approval: TokenApproval;
}

/** A trade call: the venue's decoder read its effect from the draft's bytes. */
export interface TradeStep {
  readonly kind: "trade";
  /** The host's own copy of the draft the venue built. */
  readonly draft: TxDraft;
  readonly call: DraftCall;
  readonly effect: DecodedEffect;
}

/** One step of a trade's plan, as the host read it. */
export type PlanStep = ApprovalStep | TradeStep;

/** The terms every step of a trade must keep. */
export interface TradeBounds {
  /** The agent's own wallet: it signs every step and receives the output. */
  readonly wallet: AccountRef;
  readonly amountIn: Amount;
  readonly assetOut: AssetRef;
  /** The native coin of the wallet's chain, the only input a trade call sends as value. */
  readonly nativeAsset: AssetRef;
  /**
   * The venue's declared contracts on the wallet's chain: its registry contracts, and the
   * contracts of the traded token's launch the trade was quoted with (decision 0212).
   */
  readonly contracts: readonly AccountRef[];
  /** The policy's minimum output: the quote less the slippage the policy allowed. */
  readonly minOutBase: bigint;
  /** The latest deadline a trade call may carry, in epoch milliseconds. */
  readonly latestDeadlineMs: number;
  /**
   * The venue declares that its trade calls on the chain carry no deadline, so a call without one
   * passes; any other call without one is refused as `late_deadline`.
   */
  readonly allowsNoDeadline: boolean;
  /**
   * The venue declares that its trade calls on the chain pay back what their contract rounds off
   * the input (decision 0476): a call may spend up to 1 basis point of the input less, and its
   * approval is exactly what the call spends. Left out, a call spends exactly the input.
   */
  readonly allowsRoundingRefund?: boolean;
  /** The family that writes the wallet's addresses, which compares accounts. */
  readonly family: ChainFamily;
}

/**
 * The policy's minimum output: the quoted output less the slippage the policy allowed, rounded
 * up, so the floor never moves in the venue's favor.
 */
export function minOutFloor(expectedOutBase: bigint, slippageBps: Bps): bigint {
  const kept = { numerator: BigInt(bpsPerWhole - slippageBps), denominator: BigInt(bpsPerWhole) };
  return mulDiv(expectedOutBase, kept, "up");
}

function isDeclared(account: AccountRef, bounds: TradeBounds): boolean {
  return bounds.contracts.some((contract) => isSameAccount(contract, account, bounds.family));
}

function isFromWallet(draft: TxDraft, bounds: TradeBounds): boolean {
  const isOnChain = draft.chain === accountRefParts(bounds.wallet).chain;
  return isOnChain && isSameAccount(draft.from, bounds.wallet, bounds.family);
}

// What an approval grants exactly: the input, or what the trade call spends where the venue pays
// back what it rounds off, which the trade call's own check holds within the input.
function approvedBase(trade: TradeStep, bounds: TradeBounds): bigint {
  return bounds.allowsRoundingRefund === true ? trade.effect.amountIn.base : bounds.amountIn.base;
}

// Rule 8: an approval is exact, on the input token, to a contract the venue declared.
function approvalMismatch(
  step: ApprovalStep,
  trade: TradeStep,
  bounds: TradeBounds,
): BuildMismatch | undefined {
  const { approval } = step;
  if (!isDeclared(approval.spender, bounds)) {
    return "undeclared_contract";
  }
  const isExact =
    approval.asset === bounds.amountIn.asset && approval.amountBase === approvedBase(trade, bounds);
  return isExact && step.call.nativeValue === 0n ? undefined : "other_approval";
}

// The call spends exactly the input, or within 1 basis point under it where the venue pays back
// what it rounds off; only the native coin travels as the call's value, all that the call spends.
function spendsExactly({ call, effect }: TradeStep, bounds: TradeBounds): boolean {
  const { amountIn } = bounds;
  const spentBase = effect.amountIn.base;
  const isSpent =
    bounds.allowsRoundingRefund === true
      ? spendsWithinRoundingRefund(spentBase, amountIn.base)
      : spentBase === amountIn.base;
  const value = amountIn.asset === bounds.nativeAsset ? spentBase : 0n;
  return effect.amountIn.asset === amountIn.asset && isSpent && call.nativeValue === value;
}

// A call with no deadline never expires: only a venue that declared so may build one.
function isTimely({ deadlineMs }: DecodedEffect, bounds: TradeBounds): boolean {
  return deadlineMs === undefined ? bounds.allowsNoDeadline : deadlineMs <= bounds.latestDeadlineMs;
}

function tradeMismatch(step: TradeStep, bounds: TradeBounds): BuildMismatch | undefined {
  const { call, effect } = step;
  if (!isDeclared(call.target, bounds)) {
    return "undeclared_contract";
  }
  if (!isSameAccount(effect.recipient, bounds.wallet, bounds.family)) {
    return "other_recipient";
  }
  if (!spendsExactly(step, bounds)) {
    return "other_amount";
  }
  if (effect.minOut.asset !== bounds.assetOut || effect.minOut.base < bounds.minOutBase) {
    return "low_min_out";
  }
  return isTimely(effect, bounds) ? undefined : "late_deadline";
}

interface OrderedPlan {
  readonly approval?: ApprovalStep;
  readonly trade: TradeStep;
}

// A plan is one trade call, or one token approval and then one trade call.
function orderOf(steps: readonly PlanStep[]): OrderedPlan | undefined {
  const [first, second, ...rest] = steps;
  if (rest.length > 0 || first === undefined) {
    return undefined;
  }
  if (second === undefined) {
    return first.kind === "trade" ? { trade: first } : undefined;
  }
  return first.kind === "approval" && second.kind === "trade"
    ? { approval: first, trade: second }
    : undefined;
}

/**
 * The build-step checks of the money path. Every step goes from the wallet on its chain; the plan
 * is at most one token approval, then exactly one trade call; the approval is exact on the input
 * token, to a contract the venue declared; and the trade call goes to a declared contract, pays
 * the wallet, spends exactly the input (or, where the venue pays back what it rounds off, at most
 * the input and no more than 1 basis point below it, with the approval exactly what it spends,
 * decision 0476), accepts no less than the policy's minimum output and
 * expires by the latest deadline, or carries none where the venue declared its calls carry none.
 * Gives the trade call's effect, or the first check that fails.
 */
export function checkSteps(
  steps: readonly PlanStep[],
  bounds: TradeBounds,
): Result<DecodedEffect, BuildMismatch> {
  if (!steps.every((step) => isFromWallet(step.draft, bounds))) {
    return err("other_sender");
  }
  const plan = orderOf(steps);
  if (plan === undefined) {
    return err("step_order");
  }
  const { approval, trade } = plan;
  const mismatch =
    (approval === undefined ? undefined : approvalMismatch(approval, trade, bounds)) ??
    tradeMismatch(trade, bounds);
  return mismatch === undefined ? ok(trade.effect) : err(mismatch);
}
