import { wholeGwei } from "../quote/curve-math.js";

/** A launch's supply in base units: one billion tokens of 18 decimals. */
export const launchSupply: bigint = 10n ** 27n;

/** What a launch sells on its curve: 80% of its supply. */
export const launchSale: bigint = 8n * 10n ** 26n;

const whole = 10_000n;

/** What a first buy pays besides the curve's price, in basis points of that price. */
export interface FirstBuyRates {
  /** TokenManager2's trading fee, `_tradingFeeRate()`. */
  readonly feeBps: bigint;
  /** A TaxToken9's buy tax; 0 for a plain token. The anti-sniper fee spares the creator's buy. */
  readonly taxBps: bigint;
}

/**
 * What a launch's first buy of `funds` gets at the start of its curve, as TokenManager2 works it
 * out: the curve starts with `maxRaising × 125 / 365` of the pair against `supply × 392 / 365`
 * tokens, their product kept; the funds pay the price, the fee and the tax, `funds / (1 + fee +
 * tax)` on the price; the tokens are aligned down to whole gwei. Each step rounds against the
 * buyer, so the estimate never names more than the buy gets (within 10^-7 of it, on the buys run
 * on a fork of BNB Smart Chain on 2026-11-28). A buy that would take more than the curve sells,
 * or a raise of nothing, is undefined.
 */
export function firstBuyOutOf(
  raise: { readonly maxRaising: bigint },
  funds: bigint,
  rates: FirstBuyRates,
): bigint | undefined {
  const pairStart = (raise.maxRaising * 125n) / 365n;
  if (pairStart === 0n) {
    return undefined;
  }
  const tokenStart = (launchSupply * 392n) / 365n;
  const product = pairStart * tokenStart;
  const price = (funds * whole) / (whole + rates.feeBps + rates.taxBps);
  const left = (product + pairStart + price - 1n) / (pairStart + price);
  const out = wholeGwei(tokenStart - left);
  return out > 0n && out <= launchSale ? out : undefined;
}
