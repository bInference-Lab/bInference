import { type AccountRef, BinferenceError, err, ok, type Result } from "@binference/plugin-sdk";
import type { RpcFailover, RpcReply } from "@binference/plugin-sdk/evm";
import type { Address, Hex } from "viem";
import { z } from "zod";
import { addressOf, contractOf, helperName, managerName } from "../fourmeme-contracts.js";
import {
  type BuyEstimate,
  buyEstimateOf,
  type SaleEstimate,
  saleEstimateOf,
  type TaxSide,
  taxRateCallData,
  taxRateOf,
  type TokenInfo,
  tokenInfoCallData,
  tokenInfoOf,
  tryBuyCallData,
  trySellCallData,
} from "./helper-calls.js";
import {
  feeSettingCallData,
  feeSettingOf,
  launchFeeOf,
  launchRateCallData,
  templateCallData,
  templateQuoteOf,
  type TokenTerms,
  tokenTermsCallData,
  tokenTermsOf,
  tradingFeeRateOf,
} from "./manager-calls.js";
import { type ManagerRefusal, managerRefusalOf } from "./manager-refusals.js";

/** Where the venue reads four.meme: the chain's RPC failover, its two contracts, the signal. */
export interface ManagerRead {
  readonly rpc: RpcFailover;
  readonly helper: Address;
  readonly manager: Address;
  readonly signal: AbortSignal;
}

/** Where the venue reads four.meme on a request's chain, from the contracts the host gave. */
export function managerReadOf(
  setup: { readonly rpc: ManagerRead["rpc"] },
  contracts: Readonly<Record<string, AccountRef>>,
  signal: AbortSignal,
): ManagerRead {
  return {
    rpc: setup.rpc,
    helper: addressOf(contractOf(contracts, helperName)),
    manager: addressOf(contractOf(contracts, managerName)),
    signal,
  };
}

/** What the venue reads of a token at once: Helper3's info, and TokenManager2's own terms. */
export interface TokenStanding {
  readonly info: TokenInfo;
  readonly terms: TokenTerms;
  /** The token takes an anti-sniper fee, which falls block by block after its launch. */
  readonly antiSniper: boolean;
}

/** An estimate, or why the helper reverted: a reason it names, or none it names. */
export type Estimate<T> = Result<T, ManagerRefusal | "reverted">;

const hexResultSchema: z.ZodType<Hex> = z.custom<Hex>(
  (value) => typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(value),
  { message: "An eth_call result is hex bytes." },
);

function unreadable(problem: string): BinferenceError {
  return new BinferenceError({
    code: "fourmeme.read_failed",
    message: `four.meme's contracts could not be read: ${problem}`,
  });
}

async function call(read: ManagerRead, to: Address, data: Hex): Promise<RpcReply<Hex>> {
  return read.rpc.request({
    method: "eth_call",
    params: [{ to, data }, "latest"],
    result: hexResultSchema,
    signal: read.signal,
  });
}

// A read that must answer: a revert, or an answer outside its shape, throws, so a token whose
// place is in doubt never counts as off its curve.
async function answerOf<T>(read: ManagerRead, to: Address, ask: Asked<T>): Promise<T> {
  const reply = await call(read, to, ask.data);
  if (reply.kind === "error") {
    throw unreadable(`${ask.name} reverted.`);
  }
  try {
    return ask.decode(reply.value);
  } catch {
    throw unreadable(`${ask.name} is not in the shape four.meme declares.`);
  }
}

interface Asked<T> {
  readonly name: string;
  readonly data: Hex;
  readonly decode: (data: Hex) => T;
}

/**
 * Reads a token's standing at the latest block: Helper3's `getTokenInfo`, and TokenManager2's
 * `_tokenInfos` and `_tokenInfoEx1s`. A token neither manager holds answers zeros. A revert or an
 * answer outside its shape is a fault (`fourmeme.read_failed`). Rejects when no node answers, and
 * with the signal's reason once it aborts.
 */
export async function readStanding(read: ManagerRead, token: Address): Promise<TokenStanding> {
  const [info, terms, feeSetting] = await Promise.all([
    readTokenInfo(read, token),
    answerOf(read, read.manager, {
      name: "_tokenInfos",
      data: tokenTermsCallData(token),
      decode: tokenTermsOf,
    }),
    answerOf(read, read.manager, {
      name: "_tokenInfoEx1s",
      data: feeSettingCallData(token),
      decode: feeSettingOf,
    }),
  ]);
  return { info, terms, antiSniper: feeSetting > 0n };
}

/**
 * Reads Helper3's `getTokenInfo` of a token at the latest block alone: zeros for a token neither
 * manager holds. A revert or an answer outside its shape is a fault (`fourmeme.read_failed`).
 */
export async function readTokenInfo(read: ManagerRead, token: Address): Promise<TokenInfo> {
  return answerOf(read, read.helper, {
    name: "getTokenInfo",
    data: tokenInfoCallData(token),
    decode: tokenInfoOf,
  });
}

/** Reads a TaxToken9's curve tax on one side, in percent; a fault throws. */
export async function readTaxRate(
  read: ManagerRead,
  token: Address,
  side: TaxSide,
): Promise<bigint> {
  const name = side === "buy" ? "feeRateBuy" : "feeRateSell";
  return answerOf(read, token, {
    name,
    data: taxRateCallData(side),
    decode: (data) => taxRateOf(side, data),
  });
}

/** What TokenManager2 takes of a launch: its launch fee, and its curve's trading fee in bps. */
export interface LaunchRates {
  readonly launchFee: bigint;
  readonly tradingFeeBps: bigint;
}

/** Reads TokenManager2's `_launchFee()` and `_tradingFeeRate()` at the latest block; a fault throws. */
export async function readLaunchRates(read: ManagerRead): Promise<LaunchRates> {
  const [launchFee, tradingFeeBps] = await Promise.all([
    answerOf(read, read.manager, {
      name: "_launchFee",
      data: launchRateCallData.fee,
      decode: launchFeeOf,
    }),
    answerOf(read, read.manager, {
      name: "_tradingFeeRate",
      data: launchRateCallData.tradingFee,
      decode: tradingFeeRateOf,
    }),
  ]);
  return { launchFee, tradingFeeBps };
}

/**
 * Reads the asset TokenManager2's raise template `index` trades against at the latest block: the
 * zero address for the coin, and for a template it never set. A fault throws.
 */
export async function readRaiseQuote(read: ManagerRead, index: number): Promise<Address> {
  return answerOf(read, read.manager, {
    name: "_templates",
    data: templateCallData(index),
    decode: templateQuoteOf,
  });
}

async function estimateOf<T>(read: ManagerRead, ask: Asked<T>): Promise<Estimate<T>> {
  const reply = await call(read, read.helper, ask.data);
  if (reply.kind === "result") {
    try {
      return ok(ask.decode(reply.value));
    } catch {
      throw unreadable(`${ask.name} is not in the shape four.meme declares.`);
    }
  }
  const data = hexResultSchema.safeParse(reply.data);
  const refusal = data.success ? managerRefusalOf(data.data) : undefined;
  return err(refusal ?? "reverted");
}

/** Helper3's estimate of a buy for `funds`, or why it reverted; a broken answer throws. */
export async function estimateBuy(
  read: ManagerRead,
  token: Address,
  funds: bigint,
): Promise<Estimate<BuyEstimate>> {
  return estimateOf(read, {
    name: "tryBuy",
    data: tryBuyCallData(token, funds),
    decode: buyEstimateOf,
  });
}

/** Helper3's estimate of a sale of `amount`, or why it reverted; a broken answer throws. */
export async function estimateSale(
  read: ManagerRead,
  token: Address,
  amount: bigint,
): Promise<Estimate<SaleEstimate>> {
  return estimateOf(read, {
    name: "trySell",
    data: trySellCallData(token, amount),
    decode: saleEstimateOf,
  });
}
