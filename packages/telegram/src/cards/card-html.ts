import { type Card, type CardClosing, type CardLine, receiptLine } from "@binference/engine";
import type { ReceiptAfter } from "@binference/engine/surfaces";
import { type CardDisplay, cardLinePieces } from "@binference/i18n";
import type { RichBlock, RichLine, RichMark, RichRun } from "@binference/rich-text";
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
// Every quoted line shares one block number, so quoted lines in a row show in one quote.
const quoteBlock: RichBlock = { kind: "quote", block: 1 };
const bold: RichMark = { kind: "bold" };
const italic: RichMark = { kind: "italic" };

// Telegram shows no `code` inside bold or italics, so a run in `code` keeps that mark alone.
function styled(runs: readonly RichRun[], mark: RichMark): readonly RichRun[] {
  return runs.map((run) =>
    run.marks.some((each) => each.kind === "code")
      ? run
      : { text: run.text, marks: [mark, ...run.marks] },
  );
}

// One card line as Telegram shows it, drawn from its pieces: the header in bold, a warning, a
// token that arrives as another or what becomes public in a quote, the agent's words and the
// expiry in italics, and every other line as it is.
function cardLineOf(line: CardLine, display: CardDisplay): RichLine {
  const runs = pieceRuns(cardLinePieces(line, display), display.formatter);
  if (headerKeys.has(line.key)) {
    return { block: textBlock, runs: styled(runs, bold) };
  }
  if (line.key.startsWith("card.warn.") || quotedKeys.has(line.key)) {
    return { block: quoteBlock, runs };
  }
  return { block: textBlock, runs: asideKeys.has(line.key) ? styled(runs, italic) : runs };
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
