import {
  BinferenceError,
  type Bps,
  bpsSchema,
  err,
  ok,
  type Result,
  type VenueQuote,
} from "@binference/plugin-sdk";
import type { BuyEstimate } from "../manager/helper-calls.js";
import { estimateBuy } from "../manager/read-manager.js";
import { bpsOf, bpsUp, taxedBuyFunds } from "./curve-math.js";
import { curveImpactBps } from "./price-impact.js";
import { estimateMiss, type QuoteContext, type QuoteMiss } from "./quote-miss.js";
import { routeOf } from "./trade-record.js";

const whole = 10_000n;

function bpsValue(bps: bigint): Bps {
  const parsed = bpsSchema.safeParse(Number(bps));
  if (bps > whole || !parsed.success) {
    throw new BinferenceError({
      code: "fourmeme.read_failed",
      message: "four.meme's contracts report a share above the whole trade.",
    });
  }
  return parsed.data;
}

/** What a buy's estimates tell: the tokens, what the buy spends, and what it pays as tax. */
interface BoughtTokens {
  readonly estimate: BuyEstimate;
  /** The anti-sniper fee above the trading fee, in the quote. */
  readonly sniperFee: bigint;
  /** The curve tax, in the quote. */
  readonly taxPaid: bigint;
}

/**
 * The anti-sniper fee a buy estimate holds above the trading fee, in the quote: none for a token
 * with no anti-sniper fee, whatever its least trading fee adds.
 */
export function sniperFeeOf(
  estimate: BuyEstimate,
  token: Pick<QuoteContext, "info" | "antiSniper">,
): bigint {
  const extra = estimate.fee - bpsOf(estimate.cost, token.info.feeBps);
  return token.antiSniper && extra > 0n ? extra : 0n;
}

// Helper3 leaves a TaxToken9's curve tax out, so a taxed buy is estimated again for the funds that
// buy, untaxed, what the taxed funds buy; the fee rate comes from the first, an anti-sniper fee
// included, which falls block by block, so never below the next block's.
async function boughtTokens(
  context: QuoteContext,
  first: BuyEstimate,
): Promise<Result<BoughtTokens, QuoteMiss>> {
  const { read, side, tax } = context;
  const sniperFee = sniperFeeOf(first, context);
  const funds = context.request.amountIn.base;
  if (tax.buyBps === 0n) {
    return ok({ estimate: first, sniperFee, taxPaid: 0n });
  }
  const rates = { feeBps: bpsUp(first.fee, first.cost), taxBps: tax.buyBps };
  const taxed = await estimateBuy(read, side.token, taxedBuyFunds(funds, rates));
  if (!taxed.ok) {
    return err(estimateMiss(taxed.error));
  }
  const taxPaid = bpsOf(taxed.value.cost, tax.buyBps);
  return ok({ estimate: taxed.value, sniperFee, taxPaid });
}

// The buy's quote once its tokens are known: nothing out, the curve's last tokens, and a refund
// of rounding above 1 basis point of the funds are no route.
function quoteOf(context: QuoteContext, bought: BoughtTokens): Result<VenueQuote, QuoteMiss> {
  const { request, info, tax } = context;
  const { estimate, sniperFee, taxPaid } = bought;
  const funds = request.amountIn.base;
  if (estimate.amount === 0n) {
    return err("nothing_out");
  }
  if (estimate.amount >= info.offers) {
    return err("fills_curve");
  }
  const refund = funds - estimate.cost - estimate.fee - taxPaid;
  if (refund < 0n || refund * whole > funds) {
    return err("amount_too_small");
  }
  const snipeBps = sniperFee === 0n ? 0n : bpsUp(sniperFee, funds);
  const taxBps = bpsValue(tax.buyBps + snipeBps);
  const impact = { side: "buy", amountIn: funds, amountOut: estimate.amount } as const;
  const named = { lastPrice: info.lastPrice, taxPaid: taxPaid + sniperFee };
  return ok({
    expectedOut: { asset: request.assetOut, base: estimate.amount },
    priceImpactBps: curveImpactBps({ ...impact, ...named }),
    ...(taxBps > 0 ? { taxBps } : {}),
    ...(snipeBps > 0n ? { snipeTaxBps: bpsValue(snipeBps) } : {}),
    route: routeOf({ quote: context.side.quote }),
  });
}

/**
 * Quotes a buy for exact funds on TokenManager2's curve from Helper3's `tryBuy` at the latest
 * block, with a TaxToken9's curve tax worked out as the contract takes it. The quote
 * names the curve tax and an anti-sniper fee above the trading fee as its tax, the fee apart as
 * the launch-window tax; its price impact leaves both out. A buy the helper refuses, one that gets
 * nothing, one that would take the curve's last tokens, and one whose rounding refund would pass 1
 * basis point of the funds are no route. A broken answer throws.
 */
export async function quoteBuy(context: QuoteContext): Promise<Result<VenueQuote, QuoteMiss>> {
  const first = await estimateBuy(context.read, context.side.token, context.request.amountIn.base);
  if (!first.ok) {
    return err(estimateMiss(first.error));
  }
  if (first.value.cost === 0n) {
    return err("nothing_out");
  }
  const bought = await boughtTokens(context, first.value);
  return bought.ok ? quoteOf(context, bought.value) : bought;
}
