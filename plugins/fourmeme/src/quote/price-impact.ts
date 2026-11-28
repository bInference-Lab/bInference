import type { Bps } from "@binference/plugin-sdk";
import { curveLossBps } from "@binference/plugin-sdk/evm";

// Every four.meme token has 18 decimals, and the curve's price is for one whole token.
const wad = 10n ** 18n;

/** A curve trade as its quote values it, in base units, at the curve's price before it. */
export interface CurveTrade {
  readonly side: "buy" | "sell";
  /** What the trade spends on the curve: a buy's funds, or the whole-gwei tokens a sale sells. */
  readonly amountIn: bigint;
  /** What the wallet gets, its curve tax already taken. */
  readonly amountOut: bigint;
  /** Base units of the quote for one whole token, as the last trade left it. */
  readonly lastPrice: bigint;
  /** What the quote names apart as tax: the curve tax and an anti-sniper fee, in the quote. */
  readonly taxPaid: bigint;
}

/**
 * The share of the input's value a curve trade loses at the curve's price before it, rounded up:
 * the trading fee and the price the trade moves, leaving out what the quote names apart as tax,
 * which the risk check judges against the agent's maximum tax. A curve with no price, or a trade
 * of nothing, cannot be told: the whole input.
 */
export function curveImpactBps(trade: CurveTrade): Bps {
  const { side, amountIn, amountOut, lastPrice, taxPaid } = trade;
  if (side === "buy") {
    const valueOut = (amountOut * lastPrice) / wad;
    return curveLossBps(lastPrice === 0n ? amountIn : amountIn - valueOut - taxPaid, amountIn);
  }
  const valueIn = (amountIn * lastPrice + wad - 1n) / wad;
  return curveLossBps(valueIn - amountOut - taxPaid, valueIn);
}
