import { err, ok, type Result } from "@binference/core";
import type { ProtocolErrorCode } from "@binference/protocol";
import type { CapGate } from "../confirmations/cap-gate.js";
import type { CardAnswer } from "../confirmations/card-answer.js";
import type { AnswerOutcome, Confirmations } from "../confirmations/create-confirmations.js";
import type { IntentSnapshot, StoredIntents } from "../intents/create-stored-intents.js";
import type { IntentKind } from "../intents/intent-kind.js";
import type { QuoteFailure, SimulationFailure } from "../intents/intent-reason.js";
import type { ExecuteConfirmed } from "../money-path/execute-confirmed.js";
import type { InstallStore } from "../ports.js";

/**
 * A Confirm of a live intent while the engine is locked: nothing could sign it, so the answer is
 * not taken and the card stays open for the owner to confirm once unlocked.
 */
export interface LockedOutcome {
  readonly verdict: "locked";
}

/**
 * A Confirm of an unfreeze while bInference's breaker holds the install (decision 0441): no
 * unfreeze lifts the breaker's hold, so the answer is not taken and the card stays open.
 */
interface BrakedOutcome {
  readonly verdict: "braked";
}

/**
 * A Confirm that would pass the agent's rolling 24-hour cap with the intents confirmed before it
 * (decision 0136): the answer is not taken, and the card stays open until it expires or the owner
 * cancels it.
 */
interface OverCapOutcome {
  readonly verdict: "over_cap";
}

/** An answer's outcome, with the intent as it stands after it. */
export interface AnsweredCard {
  readonly outcome: AnswerOutcome | LockedOutcome | BrakedOutcome | OverCapOutcome;
  readonly intent: IntentSnapshot;
}

/**
 * Applies the owner's answer from any surface: Telegram's tap, the console's or the CLI's call.
 * A confirmed intent then goes on to the execute step: a paper intent fills at its confirmed
 * quote, and the executor takes a live one. While the engine is locked, a Confirm of a live
 * intent waiting for its answer is refused as `locked` and changes nothing; an unfreeze's and an
 * auto order's are taken. While the breaker holds the install, a Confirm of an unfreeze is
 * refused as `braked` and changes nothing.
 */
export type AnswerCard = (
  answer: CardAnswer,
  options: { readonly signal: AbortSignal },
) => Promise<Result<AnsweredCard, "not_found">>;

/** What answers are applied through. */
export interface AnswerCardOptions {
  readonly confirmations: Confirmations;
  readonly stored: StoredIntents;
  readonly execute: ExecuteConfirmed;
  /** Whether the engine is locked, so a live intent cannot be signed. */
  readonly isLocked: () => boolean;
  /** The install, whose breaker mark a Confirm of an unfreeze reads (decision 0441). */
  readonly install: Pick<InstallStore, "read">;
  /** The rolling cap each confirmation is checked against, one agent's at a time. */
  readonly gate: CapGate;
}

// The lock is read before the answer is stored: a Confirm that could not be signed never lands. An
// unfreeze, an auto order's card, a webhook rule's card and a config change sign nothing, so a
// locked engine takes their tap (decisions 0128, 0189, 0299 and 0393).
const unsignedKinds: ReadonlySet<IntentKind> = new Set<IntentKind>([
  "unfreeze",
  "autoOrder",
  "webhookRule",
  "configChange",
]);

async function lockedAnswer(
  options: AnswerCardOptions,
  answer: CardAnswer,
  signal: AbortSignal,
): Promise<AnsweredCard | undefined> {
  if (answer.decision !== "confirm" || !options.isLocked()) {
    return undefined;
  }
  const snapshot = await options.stored.snapshot(answer.intent, { signal });
  const isWaitingLive =
    snapshot?.record.state === "awaiting_confirmation" &&
    !snapshot.record.isPaper &&
    !unsignedKinds.has(snapshot.record.kind);
  return isWaitingLive ? { outcome: { verdict: "locked" }, intent: snapshot } : undefined;
}

// An unfreeze's Confirm reads the breaker's mark before anything is stored: while it holds, the
// tap lifts nothing, tells no `notice.unfrozen` and leaves the card open.
async function brakedAnswer(
  options: AnswerCardOptions,
  answer: CardAnswer,
  signal: AbortSignal,
): Promise<AnsweredCard | undefined> {
  if (answer.decision !== "confirm") {
    return undefined;
  }
  const snapshot = await options.stored.snapshot(answer.intent, { signal });
  if (snapshot?.record.kind !== "unfreeze") {
    return undefined;
  }
  const isBraked = (await options.install.read({ signal })).breakerAtMs !== undefined;
  return isBraked ? { outcome: { verdict: "braked" }, intent: snapshot } : undefined;
}

// A Confirm runs in the agent's turn at the gate, so the outflows it is checked against are the
// ones every earlier confirmation of the agent left.
async function answerInTurn(
  options: AnswerCardOptions,
  answer: CardAnswer,
  signal: AbortSignal,
): Promise<AnsweredCard | undefined> {
  const before = await options.stored.snapshot(answer.intent, { signal });
  const answerNow = async (): Promise<AnsweredCard | undefined> => {
    const now = await options.stored.snapshot(answer.intent, { signal });
    const isWaiting = now?.record.state === "awaiting_confirmation";
    if (answer.decision === "confirm" && isWaiting && !(await options.gate.fits(now, { signal }))) {
      return { outcome: { verdict: "over_cap" }, intent: now };
    }
    const answered = await options.confirmations.answer(answer, { signal });
    const after = answered.ok
      ? await options.stored.snapshot(answer.intent, { signal })
      : undefined;
    return answered.ok && after !== undefined
      ? { outcome: answered.value, intent: after }
      : undefined;
  };
  return before === undefined || answer.decision !== "confirm"
    ? answerNow()
    : options.gate.serially(before.record.agentId, answerNow);
}

/** Creates the {@link AnswerCard} step over the confirmations and the execute step. */
export function createAnswerCard(options: AnswerCardOptions): AnswerCard {
  return async (answer, { signal }) => {
    const refused =
      (await lockedAnswer(options, answer, signal)) ??
      (await brakedAnswer(options, answer, signal));
    if (refused !== undefined) {
      return ok(refused);
    }
    const answered = await answerInTurn(options, answer, signal);
    if (answered === undefined) {
      return err("not_found");
    }
    const { outcome, intent } = answered;
    return outcome.verdict === "over_cap"
      ? ok(answered)
      : ok({ outcome, intent: await options.execute(intent, { signal }) });
  };
}

// An answer that confirmed, cancelled, or opened the next card version took effect: no error.
const verdictErrors: Readonly<
  Record<
    Exclude<AnsweredCard["outcome"]["verdict"], "requote_failed">,
    ProtocolErrorCode | undefined
  >
> = {
  confirmed: undefined,
  denied: undefined,
  reopened: undefined,
  expired: "intent.expired",
  closed: "intent.wrong_state",
  card_changed: "intent.card_changed",
  locked: "engine.locked",
  braked: "safety.breaker",
  over_cap: "limit.daily_cap",
};

const requoteErrors: Readonly<Record<QuoteFailure | SimulationFailure, ProtocolErrorCode>> = {
  no_route: "quote.no_route",
  venue_down: "quote.venue_down",
  decode_mismatch: "quote.no_route",
  price_impact: "quote.no_route",
  nothing_to_sell: "quote.no_route",
  balance_unread: "chain.rpc_down",
  needs_launch_wallet: "limit.needs_launch_wallet",
  launch_unread: "quote.venue_down",
  // A launch reads its picture once, before its pin, and is never quoted again at a tap.
  image_unreadable: "quote.no_route",
  picture_too_large: "quote.no_route",
  upload_lost: "quote.no_route",
  ceiling_lacks_call: "limit.over_ceiling",
  sign_in_refused: "quote.no_route",
  sign_in_unfit: "quote.no_route",
  sign_in_unsupported: "quote.no_route",
  sign_in_failed: "quote.venue_down",
  own_wallet_recipient: "intent.own_wallet_recipient",
  launch_paused: "quote.no_route",
  start_unpriced: "quote.no_route",
  start_unreachable: "quote.no_route",
  dry_run_failed: "quote.no_route",
  pair_closed: "quote.no_route",
  upload_region: "quote.no_route",
  upload_busy: "quote.venue_down",
  upload_picture: "quote.no_route",
  upload_pair_closed: "quote.no_route",
  upload_settings: "quote.no_route",
  upload_words: "quote.no_route",
  create_lapsing: "quote.no_route",
  raise_moved: "quote.no_route",
  gate_unavailable: "quote.no_route",
  gate_not_held: "quote.no_route",
  dividend_token_refused: "quote.no_route",
  pair_refused: "quote.no_route",
  first_buy_capped: "quote.no_route",
  spender_unlisted: "quote.no_route",
  // A bridge's quote never goes stale at a tap; its reasons end it before its card.
  bridge_no_route: "quote.no_route",
  amount_too_low: "quote.no_route",
  amount_too_high: "quote.no_route",
  bridge_liquidity: "quote.no_route",
  swap_rate: "quote.no_route",
  rescue_not_plain: "quote.no_route",
  recipient_not_wallet: "quote.no_route",
  recipient_unread: "chain.rpc_down",
  ceiling_lacks_payee: "limit.over_ceiling",
  rescue_unpaid: "limit.over_ceiling",
  bridge_chain_unpaid: "quote.no_route",
  // A staking venue's refusals end a stake at its quote, before its card (decision 0324).
  validator_unknown: "quote.no_route",
  below_min_stake: "quote.no_route",
  nothing_staked: "quote.no_route",
  exceeds_staked: "quote.no_route",
  nothing_to_claim: "quote.no_route",
  staking_paused: "quote.venue_down",
  wallet_blocked: "quote.no_route",
  claim_unpayable: "quote.no_route",
  stake_over_ceiling: "limit.over_ceiling",
  identity_exists: "intent.identity_exists",
  registry_changed: "quote.no_route",
  identity_ceiling: "limit.over_ceiling",
  simulation_reverted: "chain.simulation_failed",
  effects_differ: "chain.simulation_failed",
};

/**
 * The protocol error an answer's outcome is, or `undefined` when the answer took effect: it
 * confirmed, cancelled, or opened the next card version after a worse re-quote. A Confirm the
 * locked engine refused is `engine.locked`, which the owner retries once unlocked; one past the
 * rolling 24-hour cap is `limit.daily_cap`.
 */
export function answerError(outcome: AnsweredCard["outcome"]): ProtocolErrorCode | undefined {
  return outcome.verdict === "requote_failed"
    ? requoteErrors[outcome.reason]
    : verdictErrors[outcome.verdict];
}
