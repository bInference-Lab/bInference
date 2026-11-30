import type { Formatter } from "@binference/i18n";
import type { RichBlock, RichLine, RichMark } from "@binference/rich-text";
import { pieceRuns, type RunPiece, withMark } from "./piece-runs.js";

/**
 * How a line of a card or a reply shows: a heading wholly in bold, a line whose values stand out
 * in bold, a quote such as a warning, a note in italics, or a line of a code block, such as a
 * setting's JSON or a skill's changes; plain when it has none.
 */
export type LineLook = "heading" | "strong" | "quote" | "note" | "code";

const textBlock: RichBlock = { kind: "text" };
// Every quoted line shares one block number, so quoted lines in a row show in one quote.
const quoteBlock: RichBlock = { kind: "quote", block: 1 };
const codeBlock: RichBlock = { kind: "code", block: 2 };
const bold: RichMark = { kind: "bold" };
const italic: RichMark = { kind: "italic" };

/**
 * A line drawn from its pieces by `piece-runs.ts`, as its look shows it: words between backticks
 * in `code`, an address in `code`, and a value never markup from its text.
 */
export function lookedLine(
  pieces: readonly RunPiece[],
  formatter: Formatter,
  look?: LineLook,
): RichLine {
  if (look === "strong") {
    return { block: textBlock, runs: pieceRuns(pieces, formatter, { valueMark: bold }) };
  }
  if (look === "code") {
    return { block: codeBlock, runs: pieces.map((piece) => ({ text: piece.text, marks: [] })) };
  }
  const runs = pieceRuns(pieces, formatter);
  if (look === undefined || look === "quote") {
    return { block: look === "quote" ? quoteBlock : textBlock, runs };
  }
  return { block: textBlock, runs: withMark(runs, look === "heading" ? bold : italic) };
}
