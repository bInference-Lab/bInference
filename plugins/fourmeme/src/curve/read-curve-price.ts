import {
  err,
  ok,
  type PriceMiss,
  type PriceRead,
  type PriceReadRequest,
  type Ratio,
  type ReadAnswer,
  type Result,
} from "@binference/plugin-sdk";
import { curveAssetOf } from "@binference/plugin-sdk/evm";
import type { Address } from "viem";
import { contractOf, helperName } from "../fourmeme-contracts.js";
import { type TokenInfo, tokenInfoCallData, tokenInfoOf } from "../manager/helper-calls.js";
import { decodedAnswer } from "../manager/read-answer.js";
import type { VenueParts } from "../venue-parts.js";
import { tokenInfoFor } from "./token-info-for.js";

// Helper3 prices a token per whole token, and every four.meme token has 18 decimals.
const baseUnitsPerToken = 10n ** 18n;

/** The manager and the quote asset a token's price read was planned with. */
interface CurvePlan {
  readonly manager: Address;
  readonly quote: Address;
}

// A token TokenManager2 trades on its curve against the quote asset it traded against when the
// read was planned.
const isOnCurveAgainst = (info: TokenInfo, plan: CurvePlan): boolean =>
  info.version === 2n &&
  info.manager === plan.manager &&
  !info.liquidityAdded &&
  info.quote === plan.quote;

// The curve's price in the one answer of `getTokenInfo` its read asks, while TokenManager2 still
// trades the token on its curve against the asset of the plan.
function curvePrice(answers: readonly ReadAnswer[], plan: CurvePlan): Result<Ratio, PriceMiss> {
  const info = answers.length === 1 ? decodedAnswer(answers[0], tokenInfoOf) : undefined;
  if (info === undefined) {
    return err("unpriced");
  }
  if (!isOnCurveAgainst(info, plan)) {
    return err("replan");
  }
  return info.lastPrice > 0n
    ? ok({ numerator: info.lastPrice, denominator: baseUnitsPerToken })
    : err("unpriced");
}

/**
 * How the price watcher prices a token on TokenManager2's curve each block: one `getTokenInfo`
 * read of Helper3, whose `lastPrice` is the curve's price in base units of its quote asset for one
 * whole token. The read is planned from the token's info now: a token the registry's
 * TokenManager2 does not hold on its curve, or one that is no ERC-20 token of a chain the venue
 * trades on, is `no_price_read`. Once the token leaves its curve, or trades against another
 * asset, its answers say `replan`. A contract that cannot be read throws.
 */
export async function readCurvePrice(
  request: PriceReadRequest,
  parts: VenueParts,
  signal: AbortSignal,
): Promise<Result<PriceRead, "no_price_read">> {
  const read = await tokenInfoFor(request, parts, signal);
  const plan = read === undefined ? undefined : { manager: read.manager, quote: read.info.quote };
  if (read === undefined || plan === undefined || !isOnCurveAgainst(read.info, plan)) {
    return err("no_price_read");
  }
  const { setup, token, info } = read;
  return ok({
    quoteAsset: curveAssetOf(info.quote, setup),
    calls: [{ target: contractOf(request.contracts, helperName), input: tokenInfoCallData(token) }],
    price: (answers) => curvePrice(answers, plan),
  });
}
