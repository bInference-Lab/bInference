import type { Address } from "viem";
import type { TokenStanding } from "./read-manager.js";

// A token's creator type sits in bits 10 to 15 of its template, as four.meme's tax guide decodes
// it, and X Mode in bit 16, as its integration skill's error list does.
const creatorTypeShift = 10n;
const creatorTypeMask = 0x3fn;
const xModeBit = 0x1_0000n;
// A TaxToken9 takes a curve tax in the quote at the token's own buy and sell rates, as a fork run
// measured on both sides. No TaxToken8 was on a curve to measure on 2026-11-28 (decision 0476).
const curveTaxTypes: ReadonlySet<bigint> = new Set([9n]);

/**
 * How a token trades on the curve, by its template: `plain` with no curve tax, `taxed` (TaxToken9)
 * with the token's own curve tax, `x_mode` for a token whose buys need four.meme's signed
 * arguments, and `unread_kind` for any other creator type, TaxToken (5) and TaxToken8 among them,
 * whose trades on the curve binference has not measured.
 */
export type TokenKind = "plain" | "taxed" | "x_mode" | "unread_kind";

/** The kind a token's template names. */
export function tokenKindOf(template: bigint): TokenKind {
  if ((template & xModeBit) !== 0n) {
    return "x_mode";
  }
  const creatorType = (template >> creatorTypeShift) & creatorTypeMask;
  if (creatorType === 0n) {
    return "plain";
  }
  return curveTaxTypes.has(creatorType) ? "taxed" : "unread_kind";
}

/**
 * Why a token does not trade on TokenManager2's curve with the quote asked: a token neither
 * manager holds, one of the first TokenManager, one another manager holds, one that migrated to
 * its pool, one whose curve stopped trading, one whose curve trades against another asset, and
 * one of a kind the venue does not trade (see {@link TokenKind}).
 */
export type StandingMiss =
  | "not_fourmeme"
  | "first_manager"
  | "other_manager"
  | "migrated"
  | "not_trading"
  | "other_pair"
  | "x_mode"
  | "unread_kind";

/** Why a token's standing keeps it from trading on the registry's TokenManager2, if it does. */
export function standingMiss(
  standing: TokenStanding,
  trade: { readonly manager: Address; readonly quote: Address },
): StandingMiss | undefined {
  const { info, terms } = standing;
  if (info.version !== 2n) {
    return info.version === 1n ? "first_manager" : "not_fourmeme";
  }
  if (info.manager !== trade.manager) {
    return "other_manager";
  }
  if (info.liquidityAdded) {
    return "migrated";
  }
  if (terms.status !== 0n) {
    return "not_trading";
  }
  if (info.quote !== trade.quote) {
    return "other_pair";
  }
  const kind = tokenKindOf(terms.template);
  return kind === "x_mode" || kind === "unread_kind" ? kind : undefined;
}
