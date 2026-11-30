import type { Formatter } from "@binference/i18n";
import type { RichBlock, RichLine, RichMark } from "@binference/rich-text";
import { pieceRuns, type RunPiece, withMark } from "../format/piece-runs.js";

/**
 * One line of a fast command's reply, from a message's pieces: its own words and each value apart,
 * as the formatter or `cardLinePieces` writes them. A heading shows in bold.
 */
export interface ReplyLine {
  readonly pieces: readonly RunPiece[];
  readonly isHeading?: boolean;
}

/** An empty line, which sets one part of a reply apart from the next. */
export const blankLine: ReplyLine = { pieces: [] };

const textBlock: RichBlock = { kind: "text" };
const bold: RichMark = { kind: "bold" };

/**
 * A reply's lines as Telegram shows them (decision 0475): each drawn by `piece-runs.ts`, so words
 * between backticks show in `code`, an address in `code`, and a value never becomes markup from
 * its text; a heading in bold.
 */
export function replyRichLines(
  lines: readonly ReplyLine[],
  formatter: Formatter,
): readonly RichLine[] {
  return lines.map((line) => {
    const runs = pieceRuns(line.pieces, formatter);
    return { block: textBlock, runs: line.isHeading === true ? withMark(runs, bold) : runs };
  });
}
