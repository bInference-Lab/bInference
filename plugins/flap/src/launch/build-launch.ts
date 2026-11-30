import { BinferenceError, type LaunchBuild, type LaunchBuildRequest } from "@binference/plugin-sdk";
import { curveAssetOf } from "@binference/plugin-sdk/evm";
import type { LaunchParts } from "./launch-parts.js";
import { flapSettingsOf, isGated, isSaltLocked } from "./launch-settings.js";
import { checkFirstBuy, launchStepsOf, makerOf, placeOf } from "./launch-steps.js";
import { findTokenSalt } from "./vanity-salt.js";

/**
 * Builds a Flap launch from the launch wallet (decision 0480): a lock of its salt that pays the
 * quoted fee when it locks one, an exact approval of the Portal for a token first buy, then the
 * create call of its kind that names the uploaded metadata's CID and every setting, the holder
 * gate's collection its quote worked out among them, with a fresh salt found off line so the
 * token's address ends as the Portal takes it. The build names that token, at the address the
 * Portal gives it before the call runs. The call takes no minimum for the first buy, as the venue
 * declares (decision 0270). A fee with no lock or a lock with no fee, a gate with no collection,
 * or a chain or pair Flap does not launch on throws.
 */
export async function buildLaunch(
  request: LaunchBuildRequest,
  parts: LaunchParts,
  signal: AbortSignal,
): Promise<LaunchBuild> {
  checkFirstBuy(request);
  signal.throwIfAborted();
  const placed = placeOf(request, parts);
  const meta = request.metadataUri;
  const isLocked = isSaltLocked(request.options);
  const isFee = isLocked ? request.fee.base > 0n : request.fee.base === 0n;
  if (placed === undefined || !isFee || meta === undefined) {
    throw refuse(
      "Flap launches here only on its chains, with a fee only for a lock, once uploaded.",
    );
  }
  const settings = flapSettingsOf(request.options);
  if (isGated(request.options) && settings.gate === undefined) {
    throw refuse("A gated Flap launch names the collection its quote worked out.");
  }
  const { kind } = settings;
  const found = await findTokenSalt(makerOf(placed, kind), { kind, random: parts.random, signal });
  const lockFee = isLocked ? request.fee.base : undefined;
  const written = { meta, salt: found.salt, settings, lockFee };
  const { token, steps } = launchStepsOf(request, placed, written);
  return { token: curveAssetOf(token, placed.chain.setup), steps };
}

function refuse(message: string): BinferenceError {
  return new BinferenceError({ code: "flap.no_route", message });
}
