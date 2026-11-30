import {
  type CardLinePiece,
  explorerNameOf,
  type Formatter,
  type MessagePiece,
} from "@binference/i18n";
import type { RichMark, RichRun } from "@binference/rich-text";

/**
 * A piece runs are drawn from: a card line's, whose value names its card type, or a plain
 * message's, such as a notice's, whose every value is text.
 */
export type RunPiece = CardLinePiece | MessagePiece;

type ValuePiece = Extract<RunPiece, { readonly kind: "value" }>;

/** A backtick of a message's own words, which opens or closes `code`. */
interface Tick {
  readonly kind: "tick";
}

type Token = RunPiece | Tick;

const tick: Tick = { kind: "tick" };
const codeMark: RichMark = { kind: "code" };
// The text values a card or a notice shows whole and in `code`, so the owner taps a full address
// to copy it. An account or a hash a card shortens (`0xAbCd…Ef12`) stays plain: a copy of it is of
// no use.
const codeArguments: ReadonlySet<string> = new Set(["address", "recipient"]);
// The text values that are a page to open: a receipt's explorer page, and a late bridge's status
// page at its venue.
const linkArguments: ReadonlySet<string> = new Set(["explorerLink", "statusUrl"]);
const webProtocols: ReadonlySet<string> = new Set(["https:", "http:"]);

// A card line's value names its card type; every value of a plain message is text.
function typeOf(piece: ValuePiece): string {
  return "type" in piece ? piece.type : "text";
}

// A page to open as a link labelled with its host, when the value is a web address; anything else
// stays its text.
function linkRun(piece: ValuePiece, formatter: Formatter): RichRun | undefined {
  const isLink = linkArguments.has(piece.name) && typeOf(piece) === "text";
  const url = isLink ? URL.parse(piece.text) : null;
  if (url === null || !webProtocols.has(url.protocol)) {
    return undefined;
  }
  return {
    // oxlint-disable-next-line eslint/no-restricted-properties -- the formatter's message method picks i18n text by key; no error message is read
    text: formatter.message("telegram.link.explorer", { explorer: explorerNameOf(url.href) }),
    marks: [{ kind: "link", href: url.href }],
  };
}

/** How a line's values show beside its words: in bold, such as a limit's amount. */
export interface RunOptions {
  readonly valueMark?: RichMark;
}

// A value is never read as markup: it shows as its text, in `code` when it is a full address, or
// as a link when it is a page to open; else with the line's value mark, if it has one.
function valueRun(piece: ValuePiece, formatter: Formatter, options: RunOptions): RichRun {
  const isCode = typeOf(piece) === "text" && codeArguments.has(piece.name);
  const plain = options.valueMark === undefined ? [] : [options.valueMark];
  return (
    linkRun(piece, formatter) ?? {
      text: piece.text,
      marks: isCode ? [codeMark] : plain,
    }
  );
}

// A message's words split at their backticks; a value stays whole.
function tokensOf(pieces: readonly RunPiece[]): readonly Token[] {
  return pieces.flatMap((piece): readonly Token[] =>
    piece.kind === "value"
      ? [piece]
      : piece.text
          .split("`")
          .flatMap((text, at): readonly Token[] =>
            at === 0 ? [{ kind: "words", text }] : [tick, { kind: "words", text }],
          ),
  );
}

// A run inside a pair of backticks shows in `code`; a link keeps its own mark.
function inCode(run: RichRun): RichRun {
  return run.marks.some((mark) => mark.kind === "link") ? run : { ...run, marks: [codeMark] };
}

/**
 * A card line's or a message's pieces as runs for Telegram: the text between a pair of backticks
 * in the message's own words shows in `code` without them, and a backtick with no partner stays
 * text. A value never becomes markup from its text: it shows as itself, in `code` for the full
 * addresses of the text values `address` and `recipient`, and `explorerLink` and `statusUrl` as a
 * link labelled with the page's host when it is an `https:` or `http:` address. A shortened
 * account or hash stays plain. Every value of a plain message's pieces is text.
 */
export function pieceRuns(
  pieces: readonly RunPiece[],
  formatter: Formatter,
  options: RunOptions = {},
): readonly RichRun[] {
  const tokens = tokensOf(pieces);
  const ticks = tokens.filter((token) => token.kind === "tick").length;
  const paired = ticks - (ticks % 2);
  const runs: RichRun[] = [];
  let seen = 0;
  for (const token of tokens) {
    if (token.kind === "tick") {
      seen += 1;
      if (seen > paired) {
        runs.push({ text: "`", marks: [] });
      }
      continue;
    }
    const run =
      token.kind === "words"
        ? { text: token.text, marks: [] }
        : valueRun(token, formatter, options);
    // Each tick before this one that pairs opened or closed `code`: an odd count is inside it.
    runs.push(Math.min(seen, paired) % 2 === 1 ? inCode(run) : run);
  }
  return runs.filter((run) => run.text !== "");
}

/**
 * Runs split at their line breaks: each part on a line of its own with its run's marks, so a
 * message written over several lines shows as those lines.
 */
export function linesOfRuns(runs: readonly RichRun[]): readonly (readonly RichRun[])[] {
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
 * Runs with a mark put before their own, such as a heading's bold. A run in `code` keeps that
 * mark alone, since Telegram shows no `code` inside bold or italics.
 */
export function withMark(runs: readonly RichRun[], mark: RichMark): readonly RichRun[] {
  return runs.map((run) =>
    run.marks.some((each) => each.kind === "code")
      ? run
      : { text: run.text, marks: [mark, ...run.marks] },
  );
}
