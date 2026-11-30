import { BinferenceError, type Logger } from "@binference/core";
import type { AssetInfos } from "@binference/protocol";
import { assetsOfLine, type CardLine } from "../confirmations/card-line.js";
import { intentAssetInfos } from "../money-path/asset-infos.js";
import { throwIfLeaseLost } from "../records/lease-lost.js";
import { drawStoredCard, type StoredCard, type StoredCardReads } from "./draw-stored-card.js";

/**
 * What a closed card confirmed, which a surface keeps above its receipt: the card's header as a
 * receipt writes it, `card.header.done`, with no waiting icon and no "Confirm", and the line after
 * it, its action, with the info of every asset they name.
 */
export interface CardSummary {
  readonly lines: readonly CardLine[];
  readonly assets: AssetInfos;
}

/** What drawing a card's summary reads, and where a card it cannot draw is logged. */
export interface CardSummaryReads extends StoredCardReads {
  readonly logger?: Logger | undefined;
}

// A card's header, then its action (spec 4, section 3).
const summaryLength = 2;

// A receipt names what its card confirmed, with the header's values, no longer as a card that
// waits for an answer.
function doneHeaderOf(line: CardLine): CardLine {
  return line.key === "card.header" ? { key: "card.header.done", values: line.values } : line;
}

/**
 * The summary of a closed card version, drawn from the stored intent as its open card was.
 * `undefined` for a card the engine no longer draws: one it draws no card for, or one whose
 * drawing fails, which is logged by its code so the receipt still shows on its own. A lost lease
 * and an aborted call reject.
 */
export async function cardSummaryOf(
  reads: CardSummaryReads,
  stored: StoredCard,
  call: { readonly signal: AbortSignal },
): Promise<CardSummary | undefined> {
  try {
    const drawn = await drawStoredCard(reads, stored, call);
    if (drawn === undefined) {
      return undefined;
    }
    const lines = drawn.card.lines.slice(0, summaryLength).map(doneHeaderOf);
    const assets = intentAssetInfos(reads.chains, stored.record, lines.flatMap(assetsOfLine));
    return { lines, assets };
  } catch (error) {
    call.signal.throwIfAborted();
    throwIfLeaseLost(error);
    const errorCode = error instanceof BinferenceError ? error.code : "unexpected";
    reads.logger?.warn("card.summary_undrawn", { intentId: stored.record.id, errorCode });
    return undefined;
  }
}
