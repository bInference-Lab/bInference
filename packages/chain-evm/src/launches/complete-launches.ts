import {
  type AssetRef,
  assetRefParts,
  type FoundLaunch,
  type LaunchCompletion,
  type LaunchFacts,
  type ReadAnswer,
} from "@binference/chain";
import { type Address, isHex } from "viem";
import type { EvmChain } from "../evm-chain.js";
import type { RpcFailover } from "../rpc/rpc-call.js";
import { accountAddressOn } from "../sending/account-address-on.js";
import { readAggregate } from "../watching/read-aggregate.js";

/**
 * A launch whose logs left out its quote asset and whose completion did not read it: the feed's
 * next reads ask its completion again (decision 0476).
 */
export interface WaitingQuote {
  readonly token: AssetRef;
  readonly complete: LaunchCompletion;
  /** How many more reads that ask it may miss before it stops waiting. */
  readonly triesLeft: number;
}

/** A launch's quote asset, as a later read of its completion told it. */
export interface QuoteChange {
  readonly token: AssetRef;
  readonly quoteAsset: AssetRef;
}

/** Where one read asks its completions. */
interface CompletionReader {
  readonly chain: EvmChain;
  readonly rpc: RpcFailover;
  readonly multicall: Address;
  readonly signal: AbortSignal;
  readonly timeoutMs?: number;
}

/** The block a read's completions read: the span's last block when it is the newest, else latest. */
interface CompletionBlock {
  readonly block: bigint;
  readonly atHead: boolean;
}

/** What one read's completions told. */
interface CompletedLaunches {
  /** Each of the read's launches' facts, in its order; none for one past the first 50. */
  readonly facts: readonly LaunchFacts[];
  /** The quote assets of earlier launches that this read told. */
  readonly quotes: readonly QuoteChange[];
  /** The launches whose quote asset the next read asks again. */
  readonly waiting: readonly WaitingQuote[];
}

// A read completes at most this many launches, its own first; the rest keep what their logs say
// (decision 0256).
const maxCompletedLaunches = 50;
// A launch waits for its quote asset through at most this many reads that ask it, and at most
// this many launches wait, the newest.
const triesPerLaunch = 3;
const maxWaiting = 50;

// A completion's quote asset on another chain than the launch's is left out, as a launch's own is.
function onChainFacts(chain: EvmChain, facts: LaunchFacts): LaunchFacts {
  const { quoteAsset, ...rest } = facts;
  return quoteAsset === undefined || assetRefParts(quoteAsset).chain !== chain.ref ? rest : facts;
}

// The facts each completion read, in one Multicall3 call; none for a launch with no completion.
async function factsOf(
  reader: CompletionReader,
  at: CompletionBlock,
  completions: readonly (LaunchCompletion | undefined)[],
): Promise<readonly LaunchFacts[]> {
  const calls = completions.flatMap((complete) => complete?.calls ?? []);
  if (calls.length === 0) {
    return completions.map(() => ({}));
  }
  const answers = await readAggregate(reader.rpc, {
    multicall: reader.multicall,
    calls: calls.map(({ target, input }) => ({
      target: accountAddressOn(reader.chain, target),
      callData: isHex(input) ? input : "0x",
    })),
    signal: reader.signal,
    ...(at.atHead ? { block: at.block, atHead: true } : {}),
    ...(reader.timeoutMs === undefined ? {} : { timeoutMs: reader.timeoutMs }),
  });
  const queue: ReadAnswer[] = [...answers];
  return completions.map((complete) =>
    complete === undefined
      ? {}
      : onChainFacts(reader.chain, complete.facts(queue.splice(0, complete.calls.length))),
  );
}

// The read's launches whose logs left out their quote asset and whose completion did not read it.
function unreadOf(
  launches: readonly FoundLaunch[],
  facts: readonly LaunchFacts[],
): readonly WaitingQuote[] {
  return launches.flatMap(({ token, complete, quoteUnread }, place) =>
    quoteUnread === true && complete !== undefined && facts[place]?.quoteAsset === undefined
      ? [{ token, complete, triesLeft: triesPerLaunch }]
      : [],
  );
}

// What the asked waiting launches told: a quote asset is a change; one asked and not told has a
// try less, and one the read had no room to ask keeps its tries.
function settle(
  waiting: readonly WaitingQuote[],
  answered: readonly LaunchFacts[],
  unread: readonly WaitingQuote[],
): Pick<CompletedLaunches, "quotes" | "waiting"> {
  const quotes = waiting.flatMap(({ token }, place) => {
    const quoteAsset = answered[place]?.quoteAsset;
    return quoteAsset === undefined ? [] : [{ token, quoteAsset }];
  });
  const still = waiting.flatMap(({ token, complete, triesLeft }, place) => {
    const facts = answered[place];
    const left = facts === undefined ? triesLeft : triesLeft - 1;
    const isAgain = unread.some((launch) => launch.token === token);
    return facts?.quoteAsset !== undefined || left === 0 || isAgain
      ? []
      : [{ token, complete, triesLeft: left }];
  });
  return { quotes, waiting: [...still, ...unread].slice(-maxWaiting) };
}

/**
 * Asks the completions of a read's first 50 launches, then those of the launches still waiting
 * for their quote asset as far as the 50 leave room, in one Multicall3 call (decisions 0256 and
 * 0476). A launch whose logs left out its quote asset (`quoteUnread`) and whose completion did not
 * read it waits: each later read that asks it and is not told takes a try, and it stops waiting
 * after three; at most 50 wait, the newest. A quote asset of another chain is left out. Rejects on
 * a fault, so the caller reads the span again with the same launches waiting.
 */
export async function completeLaunches(
  reader: CompletionReader,
  at: CompletionBlock,
  read: { readonly launches: readonly FoundLaunch[]; readonly waiting: readonly WaitingQuote[] },
): Promise<CompletedLaunches> {
  const own = read.launches.slice(0, maxCompletedLaunches);
  const asked = read.waiting.slice(0, maxCompletedLaunches - own.length);
  const told = await factsOf(reader, at, [
    ...own.map(({ complete }) => complete),
    ...asked.map(({ complete }) => complete),
  ]);
  const facts = read.launches.map((_launch, place) =>
    place < own.length ? (told[place] ?? {}) : {},
  );
  const unread = unreadOf(read.launches, facts);
  return { facts, ...settle(read.waiting, told.slice(own.length), unread) };
}
