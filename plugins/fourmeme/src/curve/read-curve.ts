import type { CurveHolding, CurveRequest } from "@binference/plugin-sdk";
import { curveAssetOf } from "@binference/plugin-sdk/evm";
import { pairKeyOf, type VenueParts } from "../venue-parts.js";
import { tokenInfoFor } from "./token-info-for.js";

const offCurve: CurveHolding = { onCurve: false };

/**
 * Whether four.meme holds a token on a curve now, read from Helper3's `getTokenInfo` at the latest
 * block. A token neither TokenManager holds, one that migrated to its pool, and any asset that is
 * no ERC-20 token of a chain the venue trades on are off its curve. Any other is four.meme's, on
 * the first TokenManager's curve or TokenManager2's: it names the asset its curve trades against,
 * and the quote refuses it unless TokenManager2 trades it, so it never goes to the pools. A
 * contract that cannot be read throws.
 */
export async function readCurve(
  request: CurveRequest,
  parts: VenueParts,
  signal: AbortSignal,
): Promise<CurveHolding> {
  const read = await tokenInfoFor(request, parts, signal);
  if (read === undefined || read.info.version === 0n || read.info.liquidityAdded) {
    return offCurve;
  }
  const { setup, token, info, manager } = read;
  parts.pairs.set(pairKeyOf(setup.chain, token), { quote: info.quote, manager });
  return { onCurve: true, quoteAsset: curveAssetOf(info.quote, setup) };
}
