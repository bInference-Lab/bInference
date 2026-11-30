import { BinferenceError } from "@binference/plugin-sdk";
import type { RpcFailover } from "@binference/plugin-sdk/evm";
import { type Address, decodeFunctionResult, encodeFunctionData, type Hex, parseAbi } from "viem";
import { z } from "zod";

// What a launch's quote reads at the latest block (decision 0480), as each contract's verified
// source declares it (read on BNB Smart Chain on 2026-11-30):
// - the Portal: `SALT_LOCK_FEE`, the value a salt lock pays; `getQuoteTokenConfiguration`, whose
//   `enabled` is 1 for a quote token it takes, and `quoteTokenCreationDisabled`, its switch that
//   stops new launches against one; `nftWhitelisted`, whether a collection may gate a launch.
// - Flap's SwapRegistry: `isSwapSupported`, whether a tax token can swap its pair into a dividend
//   token, and `isBlacklisted`, a token whose dividends it skips without a word.
// - A gate's collection: `balanceOf`, which the Portal reads of every curve trade's sender.
const readsAbi = parseAbi([
  "struct QuoteTokenConfiguration { uint8 enabled; uint8 defaultCurve; uint8 alternativeCurve; uint8 nativeToQuoteSwapType; uint8 dexId; }",
  "function SALT_LOCK_FEE() view returns (uint256)",
  "function getQuoteTokenConfiguration(address quoteToken) view returns (QuoteTokenConfiguration config)",
  "function quoteTokenCreationDisabled(address quoteToken) view returns (bool disabled)",
  "function nftWhitelisted(address nft) view returns (bool allowed)",
  "function isSwapSupported(address tokenIn, address tokenOut) view returns (bool supported)",
  "function isBlacklisted(address token) view returns (bool blacklisted)",
  "function balanceOf(address owner) view returns (uint256 balance)",
]);

/** Where a launch's quote reads: the chain's RPC failover and the call's signal. */
export interface LaunchRead {
  readonly rpc: RpcFailover;
  readonly signal: AbortSignal;
}

const hexSchema: z.ZodType<Hex> = z.custom<Hex>(
  (value) => typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(value),
  { message: "An eth_call result is hex bytes." },
);

function unreadable(name: string, problem: string): BinferenceError {
  return new BinferenceError({
    code: "flap.read_failed",
    message: `A Flap launch could not be quoted: ${name} ${problem}.`,
  });
}

/** One view call: the contract, the read's name, and its calldata. */
interface ViewCall {
  readonly to: Address;
  readonly name: string;
  readonly data: Hex;
}

// One view call at the latest block, its answer read by `decode`; a revert or an answer outside
// its shape is a fault (`flap.read_failed`).
async function readAt<T>(read: LaunchRead, call: ViewCall, decode: (data: Hex) => T): Promise<T> {
  const reply = await read.rpc.request({
    method: "eth_call",
    params: [{ to: call.to, data: call.data }, "latest"],
    result: hexSchema,
    signal: read.signal,
  });
  if (reply.kind === "error") {
    throw unreadable(call.name, "reverted");
  }
  try {
    return decode(reply.value);
  } catch {
    throw unreadable(call.name, "answered outside its shape");
  }
}

// A yes or no the contract answers, by the read's name.
async function readFlag(
  read: LaunchRead,
  to: Address,
  call: {
    readonly name: "quoteTokenCreationDisabled" | "nftWhitelisted" | "isBlacklisted";
    readonly token: Address;
  },
): Promise<boolean> {
  const data = encodeFunctionData({ abi: readsAbi, functionName: call.name, args: [call.token] });
  return readAt(read, { to, name: call.name, data }, (answer) =>
    decodeFunctionResult({ abi: readsAbi, functionName: call.name, data: answer }),
  );
}

/** The value the Portal takes for a salt lock now, in wei. */
export async function readSaltLockFee(read: LaunchRead, portal: Address): Promise<bigint> {
  const name = "SALT_LOCK_FEE";
  const data = encodeFunctionData({ abi: readsAbi, functionName: name });
  return readAt(read, { to: portal, name, data }, (answer) =>
    decodeFunctionResult({ abi: readsAbi, functionName: name, data: answer }),
  );
}

/** Whether the Portal launches against a quote token now: on its list, and not switched off. */
export async function isQuoteTokenTaken(
  read: LaunchRead,
  portal: Address,
  token: Address,
): Promise<boolean> {
  const name = "getQuoteTokenConfiguration";
  const data = encodeFunctionData({ abi: readsAbi, functionName: name, args: [token] });
  const [config, isDisabled] = await Promise.all([
    readAt(read, { to: portal, name, data }, (answer) =>
      decodeFunctionResult({ abi: readsAbi, functionName: name, data: answer }),
    ),
    readFlag(read, portal, { name: "quoteTokenCreationDisabled", token }),
  ]);
  return config.enabled === 1 && !isDisabled;
}

/** Whether the Portal lets a launch's holder gate name `collection` now (`nftWhitelisted`). */
export async function isGateAllowed(
  read: LaunchRead,
  portal: Address,
  collection: Address,
): Promise<boolean> {
  return readFlag(read, portal, { name: "nftWhitelisted", token: collection });
}

/** Whether `wallet` holds an NFT of the collection, as the gate reads it. */
export async function holdsCollection(
  read: LaunchRead,
  collection: Address,
  wallet: Address,
): Promise<boolean> {
  const name = "balanceOf";
  const data = encodeFunctionData({ abi: readsAbi, functionName: name, args: [wallet] });
  const balance = await readAt(read, { to: collection, name, data }, (answer) =>
    decodeFunctionResult({ abi: readsAbi, functionName: name, data: answer }),
  );
  return balance > 0n;
}

/**
 * Whether Flap pays a tax token's dividends in `token` against `pair` (the zero address for the
 * chain's coin): its SwapRegistry knows a swap from the pair into it and has not blacklisted it.
 */
export async function paysDividendsIn(
  read: LaunchRead,
  registry: Address,
  route: { readonly pair: Address; readonly token: Address },
): Promise<boolean> {
  const name = "isSwapSupported";
  const args: readonly [Address, Address] = [route.pair, route.token];
  const data = encodeFunctionData({ abi: readsAbi, functionName: name, args });
  const [isSupported, isBlacklisted] = await Promise.all([
    readAt(read, { to: registry, name, data }, (answer) =>
      decodeFunctionResult({ abi: readsAbi, functionName: name, data: answer }),
    ),
    readFlag(read, registry, { name: "isBlacklisted", token: route.token }),
  ]);
  // The pair itself is no other token to swap into: the launch names it as the pair.
  return isSupported && !isBlacklisted && route.token !== route.pair;
}
