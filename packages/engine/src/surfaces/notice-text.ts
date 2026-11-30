import type { ChainRegistry } from "@binference/chain";
import {
  type Formatter,
  type MessagePiece,
  type NoticeWriting,
  writeNotice,
  writeNoticePieces,
} from "@binference/i18n";
import { assetInfoOf } from "../money-path/asset-infos.js";
import type { Notice } from "../pushes/notice-push.js";

/** What a notice is written with: the owner's formatter, and the chains its amounts name. */
export interface NoticeDisplay {
  readonly formatter: Formatter;
  readonly chains: ChainRegistry;
}

// Each amount's token as the registry lists it, else as the notice carries it.
function writingOf(notice: Notice, display: NoticeDisplay): NoticeWriting {
  const assets = notice.assets ?? {};
  return {
    formatter: display.formatter,
    assetInfo: (asset) => assetInfoOf(display.chains, asset) ?? assets[asset],
  };
}

/**
 * A notice as the owner reads it (spec 4, section 4), written by i18n's `writeNotice`: each
 * amount's token as the registry lists it, else as the notice carries it (an unlisted token, cut
 * and followed by its short address), else in base units with the token's short address.
 */
export function noticeText(notice: Notice, display: NoticeDisplay): string {
  return writeNotice(notice, writingOf(notice, display));
}

/**
 * The same notice as {@link noticeText}, line by line as pieces (i18n's `writeNoticePieces`): its
 * message, then each message that follows it, each the message's own words and its values apart,
 * for a surface that marks up a value by its argument and never reads its text as markup. Each
 * line's pieces joined is that line of {@link noticeText}.
 */
export function noticePieces(
  notice: Notice,
  display: NoticeDisplay,
): readonly (readonly MessagePiece[])[] {
  return writeNoticePieces(notice, writingOf(notice, display));
}
