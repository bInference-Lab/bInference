import {
  BinferenceError,
  err,
  type QuoteRequest,
  type Result,
  type VenueQuote,
} from "@binference/plugin-sdk";
import type { Address } from "viem";
import {
  type ManagerRead,
  managerReadOf,
  readStanding,
  readTaxRate,
} from "../manager/read-manager.js";
import { standingMiss, tokenKindOf } from "../manager/token-kind.js";
import { curveTradeOf, pairKeyOf, type VenueParts } from "../venue-parts.js";
import { quoteBuy } from "./buy-quote.js";
import type { CurveTax, QuoteMiss } from "./quote-miss.js";
import { quoteSale } from "./sale-quote.js";

const noTax: CurveTax = { buyBps: 0n, sellBps: 0n };
// A tax token's rates are percent; the docs bound them at 10, and anything past the whole trade
// is unreadable.
const bpsPerPercent = 100n;
const maxPercent = 100n;

async function percentOf(read: ManagerRead, token: Address, side: "buy" | "sell") {
  const percent = await readTaxRate(read, token, side);
  if (percent > maxPercent) {
    throw new BinferenceError({
      code: "fourmeme.read_failed",
      message: "A four.meme tax token reports a tax above the whole trade.",
    });
  }
  return percent * bpsPerPercent;
}

// A TaxToken9's curve tax on each side, read from the token itself.
async function curveTaxOf(read: ManagerRead, token: Address): Promise<CurveTax> {
  const [buyBps, sellBps] = await Promise.all([
    percentOf(read, token, "buy"),
    percentOf(read, token, "sell"),
  ]);
  return { buyBps, sellBps };
}

/**
 * Quotes a trade on TokenManager2's curve with the reason it may not (see {@link QuoteMiss}),
 * after reading the token's standing at the latest block: only a token of the registry's
 * TokenManager2 still trading on its curve, of a kind the venue trades, against the coin or a
 * quote token the venue serves, and only with that asset. A contract that cannot be read throws.
 */
export async function curveQuote(
  request: QuoteRequest,
  parts: VenueParts,
  signal: AbortSignal,
): Promise<Result<VenueQuote, QuoteMiss>> {
  signal.throwIfAborted();
  const trade = curveTradeOf(parts, request);
  if (trade === undefined) {
    return err("no_curve_trade");
  }
  const { setup, side } = trade;
  const read = managerReadOf(setup, request.contracts, signal);
  const standing = await readStanding(read, side.token);
  const miss = standingMiss(standing, { manager: read.manager, quote: side.quote });
  if (miss !== undefined) {
    return err(miss);
  }
  parts.pairs.set(pairKeyOf(setup.chain, side.token), { quote: side.quote, manager: read.manager });
  const isTaxed = tokenKindOf(standing.terms.template) === "taxed";
  const tax = isTaxed ? await curveTaxOf(read, side.token) : noTax;
  const context = {
    read,
    request,
    side,
    info: standing.info,
    tax,
    antiSniper: standing.antiSniper,
  };
  return side.side === "buy" ? quoteBuy(context) : quoteSale(context);
}
