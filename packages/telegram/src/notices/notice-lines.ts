import { type Notice, type NoticeDisplay, noticePieces } from "@binference/engine/surfaces";
import type { MessagePiece } from "@binference/i18n";
import type { RichBlock, RichLine, RichMark, RichRun } from "@binference/rich-text";
import { pieceRuns } from "../format/piece-runs.js";
import type { NoticePlace } from "./notice-places.js";

const textBlock: RichBlock = { kind: "text" };
const bold: RichMark = { kind: "bold" };

function joined(pieces: readonly MessagePiece[]): string {
  return pieces.map((piece) => piece.text).join("");
}

// The notice's first line after the agent's name, `telegram.notice.agent`: the name in bold, the
// message's own words as they are, and the notice's runs in the place of `{notice}`.
function namedRuns(
  name: string,
  first: readonly MessagePiece[],
  display: NoticeDisplay,
): readonly RichRun[] {
  const { formatter } = display;
  const values = { agent: name, notice: joined(first) };
  return formatter.pieces("telegram.notice.agent", values).flatMap((piece): readonly RichRun[] => {
    if (piece.kind === "words") {
      return [{ text: piece.text, marks: [] }];
    }
    return piece.name === "notice"
      ? pieceRuns(first, formatter)
      : [{ text: piece.text, marks: piece.name === "agent" ? [bold] : [] }];
  });
}

// Runs split at their line breaks, each part on a line of its own with its run's marks.
function linesOfRuns(runs: readonly RichRun[]): readonly (readonly RichRun[])[] {
  const lines: RichRun[][] = [[]];
  for (const run of runs) {
    run.text.split("\n").forEach((text, at) => {
      if (at > 0) {
        lines.push([]);
      }
      lines.at(-1)?.push({ text, marks: run.marks });
    });
  }
  return lines.map((line) => line.filter((run) => run.text !== ""));
}

/**
 * A notice as Telegram shows it (spec 4, section 4): its message, then each message that follows
 * it, drawn from their pieces, so backticked words show in `code`, an address in `code` and a page
 * to open as a link, and a value never becomes markup from its text. In the chat itself, the
 * agent's name its place names comes first, in bold (`telegram.notice.agent`). Throws what
 * `noticePieces` throws for a notice its messages cannot write.
 */
export function noticeLines(
  notice: Notice,
  place: NoticePlace,
  display: NoticeDisplay,
): readonly RichLine[] {
  const [first = [], ...after] = noticePieces(notice, display);
  const name = place.kind === "chat" ? place.agentName : undefined;
  const head =
    name === undefined ? pieceRuns(first, display.formatter) : namedRuns(name, first, display);
  const rest = after.map((pieces) => pieceRuns(pieces, display.formatter));
  return [head, ...rest].flatMap(linesOfRuns).map((runs): RichLine => ({ block: textBlock, runs }));
}
