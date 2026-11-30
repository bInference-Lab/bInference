import { applyBps, type Bps } from "@binference/core";
import type { IntentKind } from "./intent-kind.js";
import type { QuoteTerms } from "./intent-status.js";

/** The agent's card limits (spec 2, `defaults.cards`), in milliseconds and basis points. */
export interface CardRules {
  /** How long the card of a trade or a CEX order stays open: 60 s by default. */
  readonly tradeExpiryMs: number;
  /**
   * How long the card of any other kind stays open, such as a send, a stake move, a bridge, a rescue,
   * an unfreeze, an auto order, an identity registration, a token launch or an approval revoke: 10
   * min by default.
   */
  readonly otherExpiryMs: number;
  /** A tap on a quote older than this waits for a re-quote: 10 s by default. */
  readonly requoteAfterMs: number;
  /** A re-quote whose minimum out is worse by more than this opens a new card version: 50. */
  readonly requoteToleranceBps: Bps;
  /**
   * When this intent's card must close at the latest, in epoch milliseconds, such as before a
   * launch's signed create call lapses (decision 0479); absent, its kind's expiry alone.
   */
  readonly closesByMs?: number;
}

// Spec 6, section 3: trades and CEX orders get the shorter card, every other kind the longer one.
const longCardKinds: ReadonlySet<IntentKind> = new Set<IntentKind>([
  "send",
  "revokeApproval",
  "stake",
  "bridge",
  "registerIdentity",
  "launchToken",
  "rescue",
  "unfreeze",
  "autoOrder",
  "webhookRule",
  "configChange",
]);

// The least time a card must stay open for the owner to read and confirm it (decision 0479).
const leastCardMs = 30_000;

/**
 * Whether a card that must close by `closesByMs` would stay open less than 30 seconds from
 * `nowMs`, too short for the owner to read and confirm it (decision 0479). A card with no close
 * never does.
 */
export function closesTooSoon(closesByMs: number | undefined, nowMs: number): boolean {
  return closesByMs !== undefined && closesByMs - nowMs < leastCardMs;
}

/** When a card of this kind, opened at `openedAtMs`, expires: its kind's expiry, or its close if sooner. */
export function cardExpiresAt(kind: IntentKind, openedAtMs: number, rules: CardRules): number {
  const expiresAtMs =
    openedAtMs + (longCardKinds.has(kind) ? rules.otherExpiryMs : rules.tradeExpiryMs);
  return rules.closesByMs === undefined ? expiresAtMs : Math.min(expiresAtMs, rules.closesByMs);
}

/** Whether a priced quote is older than the re-quote age at `nowMs`. An unpriced one never is. */
export function isQuoteStale(quote: QuoteTerms, nowMs: number, rules: CardRules): boolean {
  return quote.minOutBase !== undefined && nowMs - quote.quotedAtMs > rules.requoteAfterMs;
}

/**
 * Whether a re-quote's minimum out is worse than the card's by more than the tolerance, compared
 * exactly in base units. A re-quote that lost its price counts as worse, so a doubt asks again.
 */
export function isWorseThanTolerance(
  card: QuoteTerms,
  requote: QuoteTerms,
  rules: CardRules,
): boolean {
  if (card.minOutBase === undefined) {
    return false;
  }
  if (requote.minOutBase === undefined) {
    return true;
  }
  const allowedDropBase = applyBps(card.minOutBase, rules.requoteToleranceBps, "down");
  return card.minOutBase - requote.minOutBase > allowedDropBase;
}
