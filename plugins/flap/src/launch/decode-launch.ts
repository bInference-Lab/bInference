import {
  type AccountRef,
  type Amount,
  accountRefSchema,
  type DecodedLaunch,
  type DecodedLaunchLock,
  err,
  ok,
  type Result,
  type TxDraft,
} from "@binference/plugin-sdk";
import { curveAssetOf, decodeEvmDraft } from "@binference/plugin-sdk/evm";
import { type Hex, zeroAddress } from "viem";
import { newTokenArgsOf } from "../portal/launch-call.js";
import { lockSaltArgsOf } from "../portal/lock-call.js";
import { newPlainTokenArgsOf } from "../portal/plain-launch-call.js";
import { createOfArgs, type DividendTokens, type FlapCreate } from "./create-call.js";
import type { LaunchChain, LaunchParts } from "./launch-parts.js";
import { plainOfArgs } from "./plain-call.js";
import type { ReadContext } from "./taken-settings.js";
import { isVanityAddress, kindOfVersion, tokenAddressOf } from "./vanity-salt.js";

// The create call's first buy for the calling wallet, which carries no minimum; none for no spend.
function firstBuyOf(spend: Amount, recipient: AccountRef): Pick<DecodedLaunch, "firstBuy"> {
  return spend.base === 0n ? {} : { firstBuy: { spend, minOut: 0n, recipient } };
}

// The create call of either kind the venue builds, with its terms and settings; undefined for any
// other call.
function createOf(
  data: Hex,
  context: ReadContext & { readonly tokens: DividendTokens },
): FlapCreate | undefined {
  const taxed = newTokenArgsOf(data);
  if (taxed !== undefined) {
    return createOfArgs(taxed, context);
  }
  const plain = newPlainTokenArgsOf(data);
  return plain === undefined ? undefined : plainOfArgs(plain, context);
}

function contextOf(draft: TxDraft, chain: LaunchChain) {
  const tokens = chain.dividendTokens;
  return { chain: draft.chain, dividendWords: [...tokens.keys()], tokens };
}

/**
 * Reads what a Flap create call does from the draft's bytes alone (decision 0480): the token of
 * its kind at the address the draft's Portal gives its salt, the words, the metadata's CID, the
 * pair, the fee the value pays beyond a coin first buy, the first buy for the calling wallet with
 * no minimum (decision 0270), and every setting, each account as its account id, with no lock,
 * which only a lock step before it writes. A draft on a chain Flap does not launch on, a call this
 * venue does not build, a token address that does not end as the Portal takes its kind, or a value
 * below a coin first buy is `unknown_call`.
 */
export function decodeLaunch(
  draft: TxDraft,
  parts: LaunchParts,
): Result<DecodedLaunch, "unknown_call"> {
  const chain = parts.chains.get(draft.chain);
  const call = decodeEvmDraft(draft);
  const create =
    chain === undefined || !call.ok
      ? undefined
      : createOf(call.value.data, contextOf(draft, chain));
  if (chain === undefined || !call.ok || create === undefined) {
    return err("unknown_call");
  }
  const { setup, implementations } = chain;
  const { terms, settings, options } = create;
  const maker = { portal: call.value.to, implementation: implementations[settings.kind] };
  const token = tokenAddressOf(maker, terms.salt);
  const coinSpend = terms.quoteToken === zeroAddress ? terms.quoteAmt : 0n;
  if (!isVanityAddress(token, settings.kind) || call.value.value < coinSpend) {
    return err("unknown_call");
  }
  const pair = curveAssetOf(terms.quoteToken, setup);
  const wallet = accountRefSchema.parse(`${draft.chain}:${call.value.from}`);
  return ok({
    token: curveAssetOf(token, setup),
    name: terms.name,
    symbol: terms.symbol,
    metadataUri: terms.meta,
    pair,
    feeBase: call.value.value - coinSpend,
    ...firstBuyOf({ asset: pair, base: terms.quoteAmt }, wallet),
    options,
  });
}

/**
 * Reads a Flap salt lock from the draft's bytes alone (decision 0480): the token of the version's
 * kind whose address the salt reserves, at the draft's Portal, and the fee its value pays; the
 * launcher's `lockSetting`, `saltLock`, is on for the plan that holds it. A draft on a chain Flap
 * does not launch on, any other call, a version this venue makes none of, an address that does not
 * end as the Portal takes its kind, or no value is `unknown_call`.
 */
export function decodeLaunchLock(
  draft: TxDraft,
  parts: LaunchParts,
): Result<DecodedLaunchLock, "unknown_call"> {
  const chain = parts.chains.get(draft.chain);
  const call = decodeEvmDraft(draft);
  const args = call.ok ? lockSaltArgsOf(call.value.data) : undefined;
  const kind = args === undefined ? undefined : kindOfVersion(args.tokenVersion);
  if (chain === undefined || !call.ok || args === undefined || kind === undefined) {
    return err("unknown_call");
  }
  const maker = { portal: call.value.to, implementation: chain.implementations[kind] };
  const token = tokenAddressOf(maker, args.salt);
  if (!isVanityAddress(token, kind) || call.value.value === 0n) {
    return err("unknown_call");
  }
  return ok({ token: curveAssetOf(token, chain.setup), feeBase: call.value.value });
}
