import { BinferenceError } from "@binference/plugin-sdk";
import { parseEvmAddress } from "@binference/plugin-sdk/evm";
import type { Address } from "viem";
import type { SaleRates } from "./curve-math.js";

/**
 * What the venue keeps of a quote for its build, as the quote's route: the curve's quote asset,
 * and for a sale the rates read at the quote, from which the build sets the sale's gross minimum.
 */
export interface TradeRecord {
  /** The curve's quote asset; the zero address for the chain's coin. */
  readonly quote: Address;
  readonly sale?: SaleRates;
}

// `<quote>` for a buy, `<quote>:<feeBps>:<minFee>:<taxBps>` for a sale, each number in base 10.
const routePattern = /^(0x[0-9a-fA-F]{40})(?::(\d{1,5}):(\d{1,78}):(\d{1,5}))?$/u;

/** The route a quote carries for its build. */
export function routeOf(record: TradeRecord): string {
  const { quote, sale } = record;
  return sale === undefined ? quote : `${quote}:${sale.feeBps}:${sale.minFee}:${sale.taxBps}`;
}

function refused(): BinferenceError {
  return new BinferenceError({
    code: "fourmeme.no_route",
    message: "The quote carries no record of four.meme's; the build needs the venue's own quote.",
  });
}

/** Reads the record of a quote the venue made; a route it did not write is a fault. */
export function tradeRecordOf(route: string | undefined): TradeRecord {
  const [, quoteText, feeBps, minFee, taxBps] = routePattern.exec(route ?? "") ?? [];
  const quote = parseEvmAddress(quoteText ?? "");
  if (!quote.ok) {
    throw refused();
  }
  if (feeBps === undefined || minFee === undefined || taxBps === undefined) {
    return { quote: quote.value };
  }
  const sale = { feeBps: BigInt(feeBps), minFee: BigInt(minFee), taxBps: BigInt(taxBps) };
  return { quote: quote.value, sale };
}
