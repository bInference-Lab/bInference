import type { Formatter } from "@binference/i18n";
import type { RichLine } from "@binference/rich-text";
import { type LineLook, lookedLine } from "../format/looked-line.js";
import type { RunPiece } from "../format/piece-runs.js";

/**
 * One line of a fast command's reply, from a message's pieces: its own words and each value apart,
 * as the formatter or `cardLinePieces` writes them, and how it shows; plain when it says none.
 */
export interface ReplyLine {
  readonly pieces: readonly RunPiece[];
  readonly look?: LineLook;
}

/** An empty line, which sets one part of a reply apart from the next. */
export const blankLine: ReplyLine = { pieces: [] };

/**
 * A reply's lines as Telegram shows them (decision 0475): each drawn by `piece-runs.ts`, so words
 * between backticks show in `code`, an address in `code`, and a value never becomes markup from
 * its text; a heading in bold, a strong line's values in bold, a quote in a quote block and a note
 * in italics.
 */
export function replyRichLines(
  lines: readonly ReplyLine[],
  formatter: Formatter,
): readonly RichLine[] {
  return lines.map((line) => lookedLine(line.pieces, formatter, line.look));
}
