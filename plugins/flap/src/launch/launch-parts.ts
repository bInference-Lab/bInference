import {
  type AccountRef,
  accountRefParts,
  type AssetRef,
  BinferenceError,
  type ChainRef,
  type Http,
  type Random,
  type TxSimulator,
} from "@binference/plugin-sdk";
import { type CurveChainSetup, curveTokenOf, parseEvmAddress } from "@binference/plugin-sdk/evm";
import { type Address, zeroAddress } from "viem";
import type { FlapLaunchChain, FlapLaunchOptions } from "../flap-options.js";
import type { FlapTokenKind } from "./vanity-salt.js";

/** One chain Flap launches on, with the registry's parts its launches read. */
export interface LaunchChain {
  readonly setup: CurveChainSetup;
  readonly simulator: Pick<TxSimulator, "simulate">;
  /** The implementation a token of each kind is a proxy of. */
  readonly implementations: { readonly [K in FlapTokenKind]: Address };
  readonly swapRegistry: Address;
  /** The collection a holder gate names; undefined where the registry names none. */
  readonly gateCollection: Address | undefined;
  /** Each registry token a tax token may pay dividends in, by its word: its symbol in lower case. */
  readonly dividendTokens: ReadonlyMap<string, Address>;
}

/** What the launcher's parts share: Flap's API, the salts' randomness and each launch chain. */
export interface LaunchParts {
  readonly http: Http;
  readonly random: Random;
  readonly chains: ReadonlyMap<ChainRef, LaunchChain>;
  /** Every dividend token's word across the chains, which the launcher's settings take. */
  readonly dividendWords: readonly string[];
  /** Each dividend token's word with its symbol as the registry writes it, which cards show. */
  readonly dividendLabels: ReadonlyMap<string, string>;
}

function refuse(chain: ChainRef, problem: string): BinferenceError {
  return new BinferenceError({
    code: "flap.bad_options",
    message: `Flap cannot launch on ${chain}: ${problem}`,
    details: { chain },
  });
}

function addressOf(chain: ChainRef, account: AccountRef): Address {
  const parts = accountRefParts(account);
  const address = parseEvmAddress(parts.address);
  if (parts.chain !== chain || !address.ok) {
    throw refuse(chain, "a contract its registry names is no EVM account of the chain.");
  }
  return address.value;
}

// A dividend token's word: its symbol in lower case, which a choice setting takes.
const wordPattern = /^[a-z][a-zA-Z0-9]{0,31}$/;

function dividendTokensOf(
  item: FlapLaunchChain,
  setup: CurveChainSetup,
): ReadonlyMap<string, Address> {
  const words = new Map<string, Address>();
  for (const { symbol, token } of item.dividendTokens) {
    const word = symbol.toLowerCase();
    const address = curveTokenOf(token, setup);
    if (address === undefined || words.has(word) || !wordPattern.test(word) || word === "self") {
      throw refuse(item.chain, `its dividend token ${symbol} is no token of the chain, or twice.`);
    }
    words.set(word, address);
  }
  return words;
}

function launchChainOf(item: FlapLaunchChain, setup: CurveChainSetup): LaunchChain {
  const { chain } = item;
  return {
    setup,
    simulator: item.simulator,
    implementations: {
      taxed: addressOf(chain, item.taxTokenImplementation),
      plain: addressOf(chain, item.plainTokenImplementation),
    },
    swapRegistry: addressOf(chain, item.swapRegistry),
    gateCollection:
      item.gateCollection === undefined ? undefined : addressOf(chain, item.gateCollection),
    dividendTokens: dividendTokensOf(item, setup),
  };
}

/**
 * The launcher's parts from the venue's options: each launch chain with the setup of the same chain
 * the venue trades on. A launch chain the venue does not trade on, one given twice, a registry
 * contract on another chain, or a dividend token that is no token of the chain, or whose symbol
 * repeats, is a fault (`flap.bad_options`).
 */
export function launchPartsOf(
  options: FlapLaunchOptions,
  setups: ReadonlyMap<ChainRef, CurveChainSetup>,
): LaunchParts {
  const chains = new Map<ChainRef, LaunchChain>();
  for (const item of options.chains) {
    const setup = setups.get(item.chain);
    if (setup === undefined || chains.has(item.chain)) {
      throw refuse(item.chain, "the venue does not trade there, or the chain is given twice.");
    }
    chains.set(item.chain, launchChainOf(item, setup));
  }
  const labels = new Map(
    options.chains.flatMap((item) =>
      item.dividendTokens.map(({ symbol }) => [symbol.toLowerCase(), symbol] as const),
    ),
  );
  return {
    http: options.http,
    random: options.random,
    chains,
    dividendWords: [...labels.keys()].toSorted(),
    dividendLabels: labels,
  };
}

/** The pair's address and whether the composition root names it as a quote token of the curves. */
export interface PairToken {
  readonly address: Address;
  readonly isNamed: boolean;
}

/**
 * The address the Portal writes for a launch's pair, the coin or an ERC-20 of the chain, and
 * whether the venue's curves trade against it: the coin, or a quote token the composition root
 * names.
 */
export function pairTokenOf(pair: AssetRef, setup: CurveChainSetup): PairToken | undefined {
  const address = curveTokenOf(pair, setup);
  if (address === undefined) {
    return undefined;
  }
  return { address, isNamed: address === zeroAddress || setup.quoteTokens.has(address) };
}
