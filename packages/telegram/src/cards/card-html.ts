import { type Card, type CardClosing, type CardLine, receiptLine } from "@binference/engine";
import type { ReceiptAfter } from "@binference/engine/surfaces";
import { type CardDisplay, cardLinePieces } from "@binference/i18n";
import type { RichBlock, RichLine } from "@binference/rich-text";
import { type LineLook, lookedLine } from "../format/looked-line.js";
import { pieceRuns } from "../format/piece-runs.js";
import { richHtmlOf } from "../format/rich-html.js";

export type { CardDisplay } from "@binference/i18n";

/** A closed card's receipt: how it closed, what followed, and what the card confirmed. */
export interface CardReceipt {
  readonly closing: CardClosing;
  /**
   * What followed a confirmation: a paper fill, or how the live intent ended on chain. Its assets
   * must be in the display's assets.
   */
  readonly after?: ReceiptAfter | undefined;
  /** The card's header and action line, which the receipt keeps above its own line. */
  readonly summary?: readonly CardLine[] | undefined;
}

// The lines a card sets apart as a quote beside its warnings: what arrives as another token and
// what becomes public for good.
const quotedKeys: ReadonlySet<string> = new Set([
  "card.bridge.otherToken",
  "card.identity.public",
  "card.launch.pinned",
  "card.launch.startPublishes",
]);
// The lines in bold: a card's header, and the header a receipt keeps of what it confirmed.
const headerKeys: ReadonlySet<string> = new Set(["card.header", "card.header.done"]);
// The lines a card writes in italics: the agent's own words and when the card expires.
const asideKeys: ReadonlySet<string> = new Set(["card.reason", "card.expiry"]);
const textBlock: RichBlock = { kind: "text" };

// How a card line shows: the header in bold, a warning, a token that arrives as another or what
// becomes public in a quote, the agent's words and the expiry in italics, every other line plain.
function lookOf(key: string): LineLook | undefined {
  if (headerKeys.has(key)) {
    return "heading";
  }
  if (key.startsWith("card.warn.") || quotedKeys.has(key)) {
    return "quote";
  }
  return asideKeys.has(key) ? "note" : undefined;
}

function cardLineOf(line: CardLine, display: CardDisplay): RichLine {
  return lookedLine(cardLinePieces(line, display), display.formatter, lookOf(line.key));
}

/**
 * A card version's lines for Telegram, one per card line (spec 4, section 3). Throws
 * `engine.card_asset_unknown` when the card names an asset `display.assets` lacks.
 */
export function cardLines(card: Card, display: CardDisplay): readonly RichLine[] {
  return card.lines.map((line) => cardLineOf(line, display));
}

/**
 * A card version as Telegram HTML from the fixed tags of `rich-html.ts`: every value is escaped
 * as text, so a token named `<b>` shows as `<b>`, never as bold.
 */
export function cardHtml(card: Card, display: CardDisplay): string {
  return richHtmlOf(cardLines(card, display));
}

/**
 * The lines a card becomes when it closes (spec 4, section 3.5): the card's header and action
 * line, when the receipt has them, then the receipt's line, its explorer page a link. Every asset
 * the summary and what followed name must be in `display.assets`.
 */
export function receiptLines(receipt: CardReceipt, display: CardDisplay): readonly RichLine[] {
  const line = receiptLine(receipt.closing, receipt.after);
  const runs = pieceRuns(cardLinePieces(line, display), display.formatter);
  const summary = (receipt.summary ?? []).map((kept) => cardLineOf(kept, display));
  return [...summary, { block: textBlock, runs }];
}

/** A card's receipt as Telegram HTML, as {@link receiptLines} draws it. */
export function receiptHtml(receipt: CardReceipt, display: CardDisplay): string {
  return richHtmlOf(receiptLines(receipt, display));
}
