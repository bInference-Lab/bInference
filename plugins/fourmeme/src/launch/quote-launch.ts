import {
  BinferenceError,
  err,
  type LaunchQuote,
  type LaunchQuoteFailure,
  type LaunchTerms,
  type LaunchUploadRefusal,
  ok,
  type Result,
} from "@binference/plugin-sdk";
import { managerReadOf, readLaunchRates } from "../manager/read-manager.js";
import { firstBuyOutOf } from "./first-buy.js";
import { checkFirstBuy, type LaunchParts, placeOf } from "./launch-parts.js";
import { maxRaisingOf, raiseOf, readRaiseTokens } from "./raise-tokens.js";

// Every four.meme token has 18 decimals.
const tokenDecimals = 18;

// The public config is read before any sign-in, so its API refuses it only for this machine or its
// region, or for too many requests; any other refusal is a fault.
function configRefusalOf(refusal: LaunchUploadRefusal): "upload_region" | "upload_busy" {
  if (refusal === "upload_region" || refusal === "upload_busy") {
    return refusal;
  }
  throw new BinferenceError({
    code: "fourmeme.api_refused",
    message: "four.meme's API refused to give its public config.",
  });
}

// A TaxToken9's buy tax in basis points, from the launch's settings; 0 for a plain token.
const buyTaxOf = (terms: LaunchTerms): bigint => {
  const tax = terms.options["buyTaxBps"];
  return typeof tax === "number" ? BigInt(tax) : 0n;
};

/**
 * Quotes a four.meme launch at the latest block, nothing uploaded: the pair from four.meme's public
 * config of raise tokens, TokenManager2's launch fee and trading fee, and the first buy's tokens at
 * the start of the curve. A pair the config does not list, on a chain four.meme does not launch on
 * here, is `no_route`; one four.meme does not open now is `pair_closed`; an API that refused this
 * machine or answered too many requests from it is `upload_region` or `upload_busy`; a first buy
 * larger than the curve sells is `dry_run_failed`. A read that fails throws.
 */
export async function quoteLaunch(
  terms: LaunchTerms,
  parts: LaunchParts,
  options: { readonly signal: AbortSignal },
): Promise<Result<LaunchQuote, LaunchQuoteFailure>> {
  const { signal } = options;
  signal.throwIfAborted();
  const placed = placeOf(terms, parts);
  if (placed === undefined) {
    return err("no_route");
  }
  const { setup } = placed.chain;
  const [tokens, rates] = await Promise.all([
    readRaiseTokens(parts.http, signal),
    readLaunchRates(managerReadOf(setup, terms.contracts, signal)),
  ]);
  if (!tokens.ok) {
    return err(configRefusalOf(tokens.error));
  }
  const raise = raiseOf(tokens.value, placed);
  if (!raise.ok) {
    return raise;
  }
  checkFirstBuy(terms);
  const fee = { asset: setup.nativeAsset, base: rates.launchFee };
  if (terms.firstBuy === undefined) {
    return ok({ fee, tokenDecimals });
  }
  const buyRates = { feeBps: rates.tradingFeeBps, taxBps: buyTaxOf(terms) };
  const firstBuyOut = firstBuyOutOf(
    { maxRaising: maxRaisingOf(raise.value) },
    terms.firstBuy.base,
    buyRates,
  );
  return firstBuyOut === undefined
    ? err("dry_run_failed")
    : ok({ fee, tokenDecimals, firstBuyOut });
}
