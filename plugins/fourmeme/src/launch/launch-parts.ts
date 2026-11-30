import {
  type AccountRef,
  accountRefParts,
  type AssetRef,
  assetRefParts,
  BinferenceError,
  type ChainRef,
  type Clock,
  type Http,
  type LaunchTerms,
} from "@binference/plugin-sdk";
import {
  type CurveChainSetup,
  curveAssetOf,
  curveTokenOf,
  parseEvmAddress,
} from "@binference/plugin-sdk/evm";
import { type Address, zeroAddress } from "viem";
import type { FourmemeLaunchChain, FourmemeLaunchOptions } from "../fourmeme-options.js";
import { type KeptFacts, keptFacts } from "../kept-facts.js";

/** One chain four.meme launches on: its curves' setup, its simulator and its API's names. */
interface LaunchChain {
  readonly setup: CurveChainSetup;
  readonly simulator: FourmemeLaunchChain["simulator"];
  /** The chain's wrapped coin, by which four.meme's public config names a raise in the coin. */
  readonly wrappedCoin: Address;
  /** four.meme's name of the chain in its API, such as `BSC`. */
  readonly apiNetwork: string;
}

/** A create call the launcher built: what its bytes alone do not say, for its decoder. */
export interface BuiltCreate {
  /** The token the call makes, from the build's dry run of it. */
  readonly token: Address;
  readonly pair: AssetRef;
  /** The pair as TokenManager2 names it: the zero address for the coin. */
  readonly pairToken: Address;
  readonly raiseIndex: number;
  /** The label four.meme keeps off chain, as the launch named it. */
  readonly label: string;
  /** Where four.meme keeps the launch's picture, which the card names. */
  readonly metadataUri: string;
  /** The TokenManager2 the call goes to. */
  readonly manager: Address;
  /** The signed arguments the build checked, byte for byte, which the decoder holds a draft to. */
  readonly createArg: `0x${string}`;
}

/** What the launcher's parts share: four.meme's API, the time, each chain, and what it built. */
export interface LaunchParts {
  readonly http: Http;
  readonly clock: Clock;
  readonly chains: ReadonlyMap<ChainRef, LaunchChain>;
  /** Each create call the launcher built, by {@link builtKeyOf}, the oldest dropped past 512. */
  readonly builds: KeptFacts<BuiltCreate>;
}

/** The key of a built create call: its chain and four.meme's request id. */
export function builtKeyOf(chain: ChainRef, requestId: bigint): string {
  return `${chain}|${requestId}`;
}

function refuse(chain: ChainRef, problem: string): BinferenceError {
  return new BinferenceError({
    code: "fourmeme.bad_options",
    message: `four.meme cannot launch on ${chain}: ${problem}`,
    details: { chain },
  });
}

function wrappedCoinOf(chain: ChainRef, asset: AssetRef): Address {
  const parts = assetRefParts(asset);
  const address = parseEvmAddress(parts.assetReference);
  if (parts.chain !== chain || parts.assetNamespace !== "erc20" || !address.ok) {
    throw refuse(chain, "its wrapped coin is no ERC-20 token of the chain.");
  }
  return address.value;
}

/**
 * The launcher's parts from the venue's options: each launch chain with the setup of the same
 * chain the venue trades on. A launch chain the venue does not trade on, one given twice, or a
 * wrapped coin of another chain is a fault (`fourmeme.bad_options`).
 */
export function launchPartsOf(
  options: FourmemeLaunchOptions,
  setups: ReadonlyMap<ChainRef, CurveChainSetup>,
): LaunchParts {
  const chains = new Map(
    options.chains.map((item) => [item.chain, launchChainOf(item, setups)] as const),
  );
  const twice = options.chains.find((item, at) =>
    options.chains.slice(0, at).some((earlier) => earlier.chain === item.chain),
  );
  if (twice !== undefined) {
    throw refuse(twice.chain, "the chain is given twice.");
  }
  return { http: options.http, clock: options.clock, chains, builds: keptFacts(512) };
}

function launchChainOf(
  item: FourmemeLaunchChain,
  setups: ReadonlyMap<ChainRef, CurveChainSetup>,
): LaunchChain {
  const setup = setups.get(item.chain);
  if (setup === undefined) {
    throw refuse(item.chain, "the venue does not trade there.");
  }
  const wrappedCoin = wrappedCoinOf(item.chain, item.wrappedCoin);
  return { setup, simulator: item.simulator, wrappedCoin, apiNetwork: item.apiNetwork };
}

/** Where a launch goes: its chain, the pair as TokenManager2 names it, and as the config does. */
export interface PlacedLaunch {
  readonly chain: LaunchChain;
  /** The zero address for the coin, else the pair token. */
  readonly pairToken: Address;
  /** The address four.meme's public config names the pair by: the wrapped coin for the coin. */
  readonly raiseAddress: Address;
}

/**
 * Where a launch's terms place it: undefined on a chain four.meme does not launch on here, for an
 * asset of another chain or kind, and for the wrapped coin as a token, which the config would name
 * as the coin.
 */
export function placeOf(terms: LaunchTerms, parts: LaunchParts): PlacedLaunch | undefined {
  const chain = parts.chains.get(accountRefParts(terms.wallet).chain);
  const pairToken = chain === undefined ? undefined : curveTokenOf(terms.pair, chain.setup);
  if (chain === undefined || pairToken === undefined || pairToken === chain.wrappedCoin) {
    return undefined;
  }
  const raiseAddress = pairToken === zeroAddress ? chain.wrappedCoin : pairToken;
  return { chain, pairToken, raiseAddress };
}

/** A first buy that spends another asset than the pair is a fault of the caller. */
export function checkFirstBuy(terms: LaunchTerms): void {
  if (terms.firstBuy !== undefined && terms.firstBuy.asset !== terms.pair) {
    throw new BinferenceError({
      code: "fourmeme.bad_launch",
      message: "A four.meme launch's first buy spends the asset its token trades against.",
    });
  }
}

/** The launch wallet's address. */
export function walletAddressOf(wallet: AccountRef): Address {
  const address = parseEvmAddress(accountRefParts(wallet).address);
  if (!address.ok) {
    throw new BinferenceError({
      code: "fourmeme.bad_launch",
      message: "A four.meme launch runs from an EVM wallet.",
    });
  }
  return address.value;
}

/** A token of the launch's chain, by its address. */
export function chainAssetOf(token: Address, placed: PlacedLaunch): AssetRef {
  return curveAssetOf(token, placed.chain.setup);
}

/** Whether two EVM addresses name the same account, whatever their case. */
export function sameAddress(one: string, two: string): boolean {
  return one.toLowerCase() === two.toLowerCase();
}
