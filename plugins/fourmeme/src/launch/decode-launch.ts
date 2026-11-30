import {
  accountRefSchema,
  type DecodedLaunch,
  err,
  ok,
  type Result,
  type TxDraft,
} from "@binference/plugin-sdk";
import { curveAssetOf, decodeEvmDraft, type EvmDraftCall } from "@binference/plugin-sdk/evm";
import { type Hex, size, zeroAddress } from "viem";
import { type CreateArg, createArgOf } from "../manager/create-arg.js";
import { createCallOf } from "../manager/manager-calls.js";
import { type BuiltCreate, builtKeyOf, type LaunchParts } from "./launch-parts.js";
import { optionsOfTemplate } from "./launch-settings.js";

// TokenManager2 takes signed arguments for 90 seconds after four.meme signed them: a call made at
// that second already reverts `Expired` (run on a fork of BNB Smart Chain on 2026-11-28).
const signedForS = 90n;

/** A create call read back: the call, its signed arguments, and what its build kept. */
interface ReadCreate {
  readonly call: EvmDraftCall;
  readonly arg: CreateArg;
  readonly args: Hex;
  readonly built: BuiltCreate;
  readonly signature: Hex;
}

function readCreate(draft: TxDraft, parts: LaunchParts): ReadCreate | undefined {
  const call = decodeEvmDraft(draft);
  const create = call.ok ? createCallOf(call.value.data) : undefined;
  const arg = create === undefined ? undefined : createArgOf(create.args);
  const built =
    arg === undefined ? undefined : parts.builds.get(builtKeyOf(draft.chain, arg.requestId));
  return call.ok && create !== undefined && arg !== undefined && built !== undefined
    ? { call: call.value, arg, args: create.args, built, signature: create.signature }
    : undefined;
}

// The call goes to the TokenManager2 its build named with the same arguments the build checked,
// found by their request id, raises its pair, carries a whole signature and pays at least a coin
// first buy.
function isBuiltCall(read: ReadCreate, coinSpend: bigint): boolean {
  const { call, arg, args, built, signature } = read;
  return (
    call.to === built.manager &&
    args.toLowerCase() === built.createArg.toLowerCase() &&
    arg.template.raiseIndex === built.raiseIndex &&
    size(signature) === 65 &&
    call.value >= coinSpend
  );
}

/**
 * Reads what a four.meme create call does from the draft's bytes: the name, the symbol, the first
 * buy and every setting the signed arguments hold, the label four.meme keeps off chain, the fee its
 * value pays beyond a coin first buy, and when its signature lapses; and from what the build of
 * that call kept, the token its dry run made, the pair and where four.meme keeps the picture. A
 * draft on a chain four.meme does not launch on, another call, arguments that do not decode, a call
 * this venue did not build or one to another contract, arguments other than the ones its build
 * checked, a raise of another pair, a signature of other than 65 bytes, or a value below a coin
 * first buy is `unknown_call`.
 */
export function decodeLaunch(
  draft: TxDraft,
  parts: LaunchParts,
): Result<DecodedLaunch, "unknown_call"> {
  const chain = parts.chains.get(draft.chain);
  const read = readCreate(draft, parts);
  const coinSpend = read?.built.pairToken === zeroAddress ? read.arg.firstBuy : 0n;
  if (chain === undefined || read === undefined || !isBuiltCall(read, coinSpend)) {
    return err("unknown_call");
  }
  const { call, arg, built } = read;
  const spend = { asset: built.pair, base: arg.firstBuy };
  const recipient = accountRefSchema.parse(`${draft.chain}:${call.from}`);
  return ok({
    token: curveAssetOf(built.token, chain.setup),
    name: arg.name,
    symbol: arg.symbol,
    metadataUri: built.metadataUri,
    pair: built.pair,
    feeBase: call.value - coinSpend,
    ...(arg.firstBuy === 0n ? {} : { firstBuy: { spend, minOut: 0n, recipient } }),
    options: optionsOfTemplate(arg.template, built.label, draft.chain),
    lapsesAtMs: Number((arg.signedAtS + signedForS) * 1_000n),
  });
}
