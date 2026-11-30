import type {
  AccountRef,
  AssetRef,
  ChainRef,
  Http,
  Random,
  TxSimulator,
} from "@binference/plugin-sdk";
import type { CurveChain } from "@binference/plugin-sdk/evm";

/** A token of the chain registry a Flap tax token may pay its dividends in, by its symbol. */
export interface FlapDividendToken {
  readonly symbol: string;
  readonly token: AssetRef;
}

/** One chain Flap launches tokens on, as the composition root gives it from the chain registry. */
export interface FlapLaunchChain {
  readonly chain: ChainRef;
  /** The chain's transaction simulator, on which a launch's quote runs its steps unsent. */
  readonly simulator: Pick<TxSimulator, "simulate">;
  /**
   * The implementation every Flap tax token on the chain is a proxy of (`flap`'s
   * `tax-token-v3-implementation`): with the Portal and a salt, it gives a token's address before
   * its create call runs.
   */
  readonly taxTokenImplementation: AccountRef;
  /** The implementation of every Flap token with no tax (`standard-token-v3-implementation`). */
  readonly plainTokenImplementation: AccountRef;
  /** Flap's SwapRegistry (`swap-registry`), which says what a tax token's dividends may be paid in. */
  readonly swapRegistry: AccountRef;
  /**
   * The collection a launch's holder gate names (`flap`'s `gate-collection`), which the quote holds
   * the Portal to letting gate a launch then; left out, no launch on the chain is gated.
   */
  readonly gateCollection?: AccountRef;
  /** The registry's tokens a tax token's dividends may be paid in, beside the pair and itself. */
  readonly dividendTokens: readonly FlapDividendToken[];
}

/** What Flap's launches are made from: its upload API, the salts' randomness and the chains. */
export interface FlapLaunchOptions {
  /** Reaches Flap's own API, which uploads and pins a launch's words and picture. */
  readonly http: Http;
  /** The random start of each salt search. */
  readonly random: Random;
  readonly chains: readonly FlapLaunchChain[];
}

/** What the Flap venue is made from: the chains it trades on, and what its launches need. */
export interface FlapOptions {
  /**
   * Each chain with its coin, the quote tokens of its curves besides the coin, each with 18
   * decimals, from the chain registry (on BNB Smart Chain, USDT and USD1), and the RPC failover
   * through which the venue reads Flap's Portal by `eth_call`.
   */
  readonly chains: readonly CurveChain[];
  /** What launches need; absent, the venue launches no token. */
  readonly launches?: FlapLaunchOptions;
}
