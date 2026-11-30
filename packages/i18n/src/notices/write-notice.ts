import type { Amount, AssetRef } from "@binference/chain";
import type { AssetInfo, AssetInfos, NoticePartView } from "@binference/protocol";
import { addressPartOf, shortAddress } from "../cards/short-address.js";
import type { Formatter } from "../format/create-formatter.js";
import type { MessageValues } from "../format/format-message.js";
import type { MessagePiece } from "../format/message-pieces.js";
import { displayOutsideText } from "../format/outside-text.js";

/** A notice as a surface writes it: its message and arguments, and the messages that follow it. */
export interface WrittenNotice extends NoticePartView {
  readonly after?: readonly NoticePartView[];
  /** The info of each token its amounts name that the registry does not list (decision 0199). */
  readonly assets?: AssetInfos;
}

/** What a notice is written with: the owner's formatter, and the info of each asset it names. */
export interface NoticeWriting {
  readonly formatter: Formatter;
  /** The asset's symbol and decimals, or `undefined` when neither the surface nor the notice knows it. */
  readonly assetInfo: (asset: AssetRef) => AssetInfo | undefined;
}

// Spec 4, section 1: a symbol is cut past 16 characters.
const symbolLength = 16;

// A token's symbol: a verified one as it is; an unverified one cut, made visible and followed by
// its short address, as a card shows it.
function symbolText(amount: Amount, info: AssetInfo, formatter: Formatter): string {
  if (info.verified) {
    return info.symbol;
  }
  return formatter.message("card.value.unverifiedToken", {
    symbol: displayOutsideText(info.symbol, symbolLength),
    address: shortAddress(addressPartOf(amount.asset)),
  });
}

// An amount in its token's units and symbol, or in base units with the token's short address
// when nothing knows the token.
function amountText(amount: Amount, writing: NoticeWriting): string {
  const { formatter } = writing;
  const info = writing.assetInfo(amount.asset);
  return info === undefined
    ? `${amount.base.toString()} ${shortAddress(addressPartOf(amount.asset))}`
    : `${formatter.tokenAmount(amount.base, info.decimals)} ${symbolText(amount, info, formatter)}`;
}

// Words a list argument holds, joined as the owner's language lists them.
function listText(items: readonly string[], formatter: Formatter): string {
  return items.join(formatter.locale === "zh" ? String.fromCodePoint(0x3001) : ", ");
}

// An argument a message gained after notices were stored without it, by the argument it was split
// from: a stored `notice.configChanged` names its restart keys only in `afterRestart`, the value
// `none` when there are none.
const splitArguments: Readonly<Record<string, readonly (readonly [string, string])[]>> = {
  "notice.configChanged": [["restartKeys", "afterRestart"]],
};

// The values of a notice stored before its message gained an argument, with that argument filled
// from the one it was split from, so the notice still writes.
function storedValues(part: NoticePartView): Readonly<Record<string, string>> {
  const missing = (splitArguments[part.key] ?? []).filter(([name]) => !(name in part.values));
  const filled = missing.map(([name, from]) => [name, part.values[from] ?? ""] as const);
  return { ...part.values, ...Object.fromEntries(filled) };
}

// A message's arguments as it takes them: each time as the day and time in the owner's timezone,
// each amount in its token's units and symbol, each list joined as the owner's language lists
// words, and each part as its own message, written first.
function valuesOf(part: NoticePartView, writing: NoticeWriting): MessageValues {
  const { formatter } = writing;
  const times = Object.entries(part.times ?? {}).map(
    ([name, atMs]: readonly [string, number]) => [name, formatter.dateTime(atMs)] as const,
  );
  const amounts = Object.entries(part.amounts ?? {}).map(
    ([name, amount]: readonly [string, Amount]) => [name, amountText(amount, writing)] as const,
  );
  const parts = Object.entries(part.parts ?? {}).map(
    ([name, inner]: readonly [string, NoticePartView]) =>
      [name, messageText(inner, writing)] as const,
  );
  const lists = Object.entries(part.lists ?? {}).map(
    ([name, items]: readonly [string, readonly string[]]) =>
      [name, listText(items, formatter)] as const,
  );
  const filled = [...times, ...amounts, ...lists, ...parts];
  return { ...storedValues(part), ...Object.fromEntries(filled) };
}

function messageText(part: NoticePartView, writing: NoticeWriting): string {
  return writing.formatter.message(part.key, valuesOf(part, writing));
}

/**
 * A notice as the owner reads it (spec 4, section 4), as pieces: its message first, then each
 * message that follows it, each a line of its own, written as {@link writeNotice} writes them. A
 * line's pieces are its message's own words and each value that fills a bare `{name}` argument
 * apart, so a surface marks up a value by its argument and never reads its text as markup; a part
 * is one value, written whole in the owner's language. The texts of a line's pieces joined are
 * that line of {@link writeNotice}.
 */
export function writeNoticePieces(
  notice: WrittenNotice,
  writing: NoticeWriting,
): readonly (readonly MessagePiece[])[] {
  return [notice, ...(notice.after ?? [])].map((part) =>
    writing.formatter.pieces(part.key, valuesOf(part, writing)),
  );
}

/**
 * A notice as the owner reads it (spec 4, section 4), the same on every surface: its message in
 * the owner's language, with each time as the day and time in the owner's timezone, each amount in
 * its token's units and symbol (an unverified token's cut and followed by its short address), each
 * part as its own message, and each message that follows it on a line of its own. A surface shows
 * it as plain text, or escapes it for its own markup.
 */
export function writeNotice(notice: WrittenNotice, writing: NoticeWriting): string {
  return writeNoticePieces(notice, writing)
    .map((pieces) => pieces.map((piece) => piece.text).join(""))
    .join("\n");
}
