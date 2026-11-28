import type { QuoteRequest } from "@binference/plugin-sdk";
import type { CurveSide } from "@binference/plugin-sdk/evm";
import type { TokenInfo } from "../manager/helper-calls.js";
import type { ManagerRefusal } from "../manager/manager-refusals.js";
import type { ManagerRead } from "../manager/read-manager.js";
import type { StandingMiss } from "../manager/token-kind.js";

/**
 * Why the venue quotes no route: no buy or sale between a token and a quote asset it serves on a
 * chain it trades on; a token whose standing keeps it off TokenManager2's curve
 * ({@link StandingMiss}); a sale whose whole-gwei amount is nothing (`amount_too_small`) or leaves
 * more than 1 basis point of the input unsold (`amount_unaligned`); a buy whose rounding refund
 * would pass 1 basis point (`amount_too_small`); a buy that would take the curve's last tokens
 * (`fills_curve`); a trade that would get nothing; a sale while the token's anti-sniper fee is
 * above the trading fee (`sniper_fee_sale`); and an estimate Helper3 refused, by its documented
 * reason or none (`estimate_reverted`).
 */
export type QuoteMiss =
  | "no_curve_trade"
  | StandingMiss
  | "amount_too_small"
  | "amount_unaligned"
  | "fills_curve"
  | "nothing_out"
  | "sniper_fee_sale"
  | ManagerRefusal
  | "estimate_reverted";

/** A token's curve tax on each side, in basis points; 0 on both for a token with none. */
export interface CurveTax {
  readonly buyBps: bigint;
  readonly sellBps: bigint;
}

/** What a buy's or a sale's quote reads from: the trade, its token's curve and its curve tax. */
export interface QuoteContext {
  readonly read: ManagerRead;
  readonly request: QuoteRequest;
  readonly side: CurveSide;
  readonly info: TokenInfo;
  readonly tax: CurveTax;
  /** The token takes an anti-sniper fee, which falls block by block after its launch. */
  readonly antiSniper: boolean;
}

/** A miss for an estimate Helper3 refused. */
export function estimateMiss(error: ManagerRefusal | "reverted"): QuoteMiss {
  return error === "reverted" ? "estimate_reverted" : error;
}
