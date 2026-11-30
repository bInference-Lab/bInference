import type { CardLinePiece, Formatter } from "@binference/i18n";
import type { RichMark, RichRun } from "@binference/rich-text";

type ValuePiece = Extract<CardLinePiece, { readonly kind: "value" }>;

/** A backtick of a message's own words, which opens or closes `code`. */
interface Tick {
  readonly kind: "tick";
}

type Token = CardLinePiece | Tick;

const tick: Tick = { kind: "tick" };
const codeMark: RichMark = { kind: "code" };
// The text values a card shows whole and in `code`, so the owner taps a full address to copy it.
// An account or a hash a card shortens (`0xAbCd…Ef12`) stays plain: a copy of it is of no use.
const codeArguments: ReadonlySet<string> = new Set(["address", "recipient"]);
const webProtocols: ReadonlySet<string> = new Set(["https:", "http:"]);

// A receipt's explorer page as a link labelled with the explorer's host, when the value is a web
// address; anything else stays its text.
function explorerRun(piece: ValuePiece, formatter: Formatter): RichRun | undefined {
  const url = piece.name === "explorerLink" && piece.type === "text" ? URL.parse(piece.text) : null;
  if (url === null || !webProtocols.has(url.protocol)) {
    return undefined;
  }
  const explorer = url.host.replace(/^www\./u, "");
  return {
    // oxlint-disable-next-line eslint/no-restricted-properties -- the formatter's message method picks i18n text by key; no error message is read
    text: formatter.message("telegram.link.explorer", { explorer }),
    marks: [{ kind: "link", href: url.href }],
  };
}

// A value is never read as markup: it shows as its text, in `code` when it is a full address, or
// as a link when it is a receipt's explorer page.
function valueRun(piece: ValuePiece, formatter: Formatter): RichRun {
  const isCode = piece.type === "text" && codeArguments.has(piece.name);
  return (
    explorerRun(piece, formatter) ?? {
      text: piece.text,
      marks: isCode ? [codeMark] : [],
    }
  );
}

// A message's words split at their backticks; a value stays whole.
function tokensOf(pieces: readonly CardLinePiece[]): readonly Token[] {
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
 * A card line's pieces as runs for Telegram: the text between a pair of backticks in the message's
 * own words shows in `code` without them, and a backtick with no partner stays text. A value never
 * becomes markup from its text: it shows as itself, in `code` for the full addresses of the text
 * values `address` and `recipient`, and `explorerLink` as a link labelled with the explorer's host
 * when it is an `https:` or `http:` address. A shortened account or hash stays plain.
 */
export function pieceRuns(
  pieces: readonly CardLinePiece[],
  formatter: Formatter,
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
      token.kind === "words" ? { text: token.text, marks: [] } : valueRun(token, formatter);
    // Each tick before this one that pairs opened or closed `code`: an odd count is inside it.
    runs.push(Math.min(seen, paired) % 2 === 1 ? inCode(run) : run);
  }
  return runs.filter((run) => run.text !== "");
}
