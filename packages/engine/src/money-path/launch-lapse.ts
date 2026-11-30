import { type CardRules, closesTooSoon } from "../intents/card-rules.js";
import type { IntentRecord } from "../intents/intent-record.js";
import { tokenLaunchQuoteDocument } from "../intents/token-launch-quote.js";

// A launch whose launchpad's API signed its create call: four.meme's lapses 90 seconds after
// four.meme signed it (decision 0479).

// How long before its create call lapses a launch's card closes: 20 seconds (decision 0479).
const launchLapseMarginMs = 20_000;

// When the card of a launch whose create call lapses at `lapsesAtMs` closes.
function cardClosesByOf(lapsesAtMs: number): number {
  return lapsesAtMs - launchLapseMarginMs;
}

/**
 * Whether a create call lapses too soon for a card: one opened now would stay open less than 30
 * seconds before it closes (decision 0479). A call that never lapses never is.
 */
export function isLapsing(lapsesAtMs: number | undefined, nowMs: number): boolean {
  return lapsesAtMs !== undefined && closesTooSoon(cardClosesByOf(lapsesAtMs), nowMs);
}

/**
 * An intent's card rules with its close: a launch whose stored quote holds a create call that
 * lapses closes every card version, and so every confirmation, 20 seconds before it (decision
 * 0479). Any other intent's rules are as given.
 */
export function withLaunchClose(
  record: Pick<IntentRecord, "kind" | "quote">,
  rules: CardRules,
): CardRules {
  const { kind, quote } = record;
  const lapsesAtMs =
    kind === "launchToken" && quote !== undefined
      ? tokenLaunchQuoteDocument.decode(quote).lapsesAtMs
      : undefined;
  return lapsesAtMs === undefined ? rules : { ...rules, closesByMs: cardClosesByOf(lapsesAtMs) };
}

/**
 * Whether a create call is past its card's close, so no one may sign it: its last 20 seconds leave
 * no time for the wallet queue, the signatures and the blocks (decision 0479).
 */
export function isPastCardClose(lapsesAtMs: number | undefined, nowMs: number): boolean {
  return lapsesAtMs !== undefined && nowMs >= cardClosesByOf(lapsesAtMs);
}
