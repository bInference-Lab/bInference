import { bpsSchema, err, ok, type Result, type VenueQuote } from "@binference/plugin-sdk";
import { estimateBuy, estimateSale } from "../manager/read-manager.js";
import { sniperFeeOf } from "./buy-quote.js";
import { bpsOf, bpsUp, type SaleRates, wholeGwei } from "./curve-math.js";
import { curveImpactBps } from "./price-impact.js";
import { estimateMiss, type QuoteContext, type QuoteMiss } from "./quote-miss.js";
import { routeOf } from "./trade-record.js";

const whole = 10_000n;

/** The whole-gwei amount a sale sells of its input, or why it sells none. */
export function soldAmountOf(
  amountIn: bigint,
): Result<bigint, "amount_too_small" | "amount_unaligned"> {
  const sold = wholeGwei(amountIn);
  if (sold === 0n) {
    return err("amount_too_small");
  }
  return (amountIn - sold) * whole > amountIn ? err("amount_unaligned") : ok(sold);
}

// Whether a token's anti-sniper fee is above the trading fee now, by Helper3's estimate of a buy
// of the sale's gross price: what a sale pays in the window is unmeasured, so the venue sells none
// then (decision 0476). An estimate that fails counts as above.
async function inSniperWindow(context: QuoteContext, gross: bigint): Promise<boolean> {
  if (!context.antiSniper) {
    return false;
  }
  const probe = await estimateBuy(context.read, context.side.token, gross);
  return !probe.ok || sniperFeeOf(probe.value, context) > 0n;
}

/**
 * Quotes a sale on TokenManager2's curve from Helper3's `trySell` at the latest block, of the
 * input aligned down to whole gwei: the rest stays in the wallet, within the 1 basis point a
 * rounding refund may take (decision 0476). What it nets is the curve's gross price less the fee
 * the helper names and a TaxToken9's curve tax, which the helper leaves out. The
 * quote names that tax, keeps the rates for the build's gross minimum, and leaves the tax out of
 * its price impact. A sale that sells nothing, the helper refuses, or that nets nothing is no
 * route, and so is one while the token's anti-sniper fee is above the trading fee. A broken answer
 * throws.
 */
export async function quoteSale(context: QuoteContext): Promise<Result<VenueQuote, QuoteMiss>> {
  const { read, request, side, info, tax } = context;
  const sold = soldAmountOf(request.amountIn.base);
  if (!sold.ok) {
    return sold;
  }
  const estimate = await estimateSale(read, side.token, sold.value);
  if (!estimate.ok) {
    return err(estimateMiss(estimate.error));
  }
  const { funds, fee } = estimate.value;
  const gross = funds + fee;
  const taxPaid = bpsOf(gross, tax.sellBps);
  const net = funds - taxPaid;
  if (net <= 0n) {
    return err("nothing_out");
  }
  if (await inSniperWindow(context, gross)) {
    return err("sniper_fee_sale");
  }
  // The fee as the helper charges it, an anti-sniper fee included, never below the manager's.
  const charged = bpsUp(fee, gross);
  const rates: SaleRates = {
    feeBps: charged > info.feeBps ? charged : info.feeBps,
    minFee: info.minFee,
    taxBps: tax.sellBps,
  };
  const valued = { side: "sell", amountIn: sold.value, amountOut: net } as const;
  const taxBps = bpsSchema.parse(Number(tax.sellBps));
  return ok({
    expectedOut: { asset: request.assetOut, base: net },
    priceImpactBps: curveImpactBps({ ...valued, lastPrice: info.lastPrice, taxPaid }),
    ...(taxBps > 0 ? { taxBps } : {}),
    route: routeOf({ quote: side.quote, sale: rates }),
  });
}
