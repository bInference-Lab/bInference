import {
  type AccountRef,
  accountRefSchema,
  type Amount,
  type AssetRef,
  assetRefSchema,
  type ChainRef,
  chainRefSchema,
  type LaunchpadVenue,
  type QuoteRequest,
} from "@binference/plugin-sdk";
import type { RpcFailover, RpcReply } from "@binference/plugin-sdk/evm";
import { z } from "zod";
import type { FourmemeOptions } from "../fourmeme-options.js";
import { createFourmemeVenue } from "../fourmeme-venue.js";
import { type RecordedAnswer, recordedCalls } from "./recorded-answers.js";

/** BSC, the chain the answers were recorded on. */
export const bscChain: ChainRef = chainRefSchema.parse("eip155:56");

/** BNB, BSC's own coin. */
export const bnb: AssetRef = assetRefSchema.parse("eip155:56/slip44:714");

const erc20 = (address: string): AssetRef => assetRefSchema.parse(`${bscChain}/erc20:${address}`);
const account = (address: string): AccountRef => accountRefSchema.parse(`${bscChain}:${address}`);

/** USDT on BSC, a quote token of four.meme's curves. */
export const usdt: AssetRef = erc20("0x55d398326f99059fF775485246999027B3197955");

/** USD1 on BSC, a quote token of four.meme's curves. */
export const usd1: AssetRef = erc20("0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d");

/** A plain token on its curve against BNB, with nothing bought yet. */
export const plainToken: AssetRef = erc20("0x8D688dEB5Ae8d730efa14ceB10e8aE96629c4444");

/** A TaxToken9 on its curve against BNB, with a 1% curve tax on each side. */
export const taxedToken: AssetRef = erc20("0x3db152DB226D941E5Bd1d3D253fd5ea0fB38fffF");

/** A plain token on its curve against USDT, whose anti-sniper fee had fallen to nothing. */
export const usdtToken: AssetRef = erc20("0x564B52429999C3a715F487742952078459824444");

/** A token that migrated to its pool. */
export const migratedToken: AssetRef = erc20("0x924fa68a0FC644485b8df8AbfA0A41C2e7744444");

/** TokenManager2 on BSC, as the registry lists it. */
export const managerAddress = "0x5c952063c7fc8610FFDB798152D69F0B9550762b";

/** TokenManagerHelper3 on BSC, as the registry lists it. */
const helperAddress = "0xF251F83e40a78868FcfA3FA4599Dad6494E46034";

/** The venue's registry contracts on BSC, as the host gives them with a request. */
export const fourmemeContracts: Readonly<Record<string, AccountRef>> = {
  "token-manager-2": account(managerAddress),
  "token-manager-helper-3": account(helperAddress),
};

/** The wallet the recorded trades are quoted for. */
export const recordedWallet: AccountRef = account("0x000000000000000000000000000000000000bEEF");

/** The recorded answers, by `<contract>|<calldata>`, the contract lowercase. */
export type ScriptedAnswers = ReadonlyMap<string, RecordedAnswer>;

/** The key of an `eth_call` among {@link ScriptedAnswers}. */
const callKeyOf = (to: string, data: string): string => `${to.toLowerCase()}|${data}`;

/** Every answer recorded on 2026-11-28, by the call that asked for it. */
export const recordedAnswers: ScriptedAnswers = new Map(
  recordedCalls.map(([, to, data, answer]) => [callKeyOf(to, data), answer]),
);

/** The recorded answer of one labelled call, which a test may change. */
export function recordedCall(label: string): { readonly to: string; readonly data: string } {
  const found = recordedCalls.find(([named]) => named === label);
  if (found === undefined) {
    throw new Error(`No call is recorded as ${label}.`);
  }
  return { to: found[1], data: found[2] };
}

/** An RPC failover that answers recorded `eth_call`s and keeps what it was asked. */
export interface ScriptedManager extends RpcFailover {
  /** The `<contract>|<calldata>` of each call, oldest first. */
  readonly asked: readonly string[];
}

const callSchema = z.tuple([
  z.object({ to: z.string(), data: z.templateLiteral(["0x", z.string()]) }),
  z.literal("latest"),
]);

// A recorded revert as a node's error reply, and a recorded result as its result reply.
function replyOf<T>(answer: RecordedAnswer, result: z.ZodType<T>): RpcReply<T> {
  if ("revert" in answer) {
    const reverted = { code: 3, message: "execution reverted", data: answer.revert };
    return { kind: "error", endpoint: "recorded", ...reverted };
  }
  return { kind: "result", endpoint: "recorded", value: result.parse(answer.result) };
}

/**
 * A failover that answers `eth_call`s from `answers`, for tests. Any other method, or a call it
 * holds no answer for, throws, so a test never reads past what was recorded.
 */
export function scriptedManager(answers: ScriptedAnswers = recordedAnswers): ScriptedManager {
  const asked: string[] = [];
  return {
    asked,
    async request(call) {
      call.signal.throwIfAborted();
      const [{ to, data }] = callSchema.parse(call.params);
      const key = callKeyOf(to, data);
      asked.push(key);
      const answer = answers.get(key);
      if (call.method !== "eth_call" || answer === undefined) {
        throw new Error(`No answer is recorded for ${call.method} ${key}.`);
      }
      return Promise.resolve(replyOf(answer, call.result));
    },
    health: () => [],
  };
}

/** The recorded answers with some changed, by the call's label: a constructed answer. */
export function answersWith(
  changes: readonly (readonly [label: string, answer: RecordedAnswer])[],
): ScriptedAnswers {
  const changed = new Map(recordedAnswers);
  for (const [label, answer] of changes) {
    const { to, data } = recordedCall(label);
    changed.set(callKeyOf(to, data), answer);
  }
  return changed;
}

/** The answers with calls no recorded label names answered too: a constructed answer. */
export function answersForCalls(
  answers: ScriptedAnswers,
  calls: readonly (readonly [
    call: { readonly to: string; readonly data: string },
    RecordedAnswer,
  ])[],
): ScriptedAnswers {
  const changed = new Map(answers);
  for (const [{ to, data }, answer] of calls) {
    changed.set(callKeyOf(to, data), answer);
  }
  return changed;
}

/**
 * The venue on BSC over a scripted failover, with USDT and USD1 as its quote tokens, telling its
 * refusals to `onRefusal` when given.
 */
export function venueOver(
  rpc: RpcFailover,
  onRefusal?: FourmemeOptions["onRefusal"],
): LaunchpadVenue {
  return createFourmemeVenue({
    chains: [{ chain: bscChain, nativeAsset: bnb, quoteTokens: [usdt, usd1], rpc }],
    ...(onRefusal === undefined ? {} : { onRefusal }),
  });
}

/** A quote request from the recorded wallet, with the venue's registry contracts. */
export function requestOf(amountIn: Amount, assetOut: AssetRef): QuoteRequest {
  return { wallet: recordedWallet, amountIn, assetOut, contracts: fourmemeContracts };
}
