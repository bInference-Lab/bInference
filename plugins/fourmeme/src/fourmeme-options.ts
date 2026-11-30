import type { AssetRef, ChainRef, Clock, Http, TxSimulator } from "@binference/plugin-sdk";
import type { CurveChain } from "@binference/plugin-sdk/evm";
import type { QuoteMiss } from "./quote/quote-miss.js";

/** Why the venue quoted no route for a four.meme token, which the host only sees as `no_route`. */
export interface FourmemeRefusal {
  readonly chain: ChainRef;
  readonly token: AssetRef;
  readonly reason: QuoteMiss;
}

/** One chain four.meme launches tokens on, as the composition root gives it. */
export interface FourmemeLaunchChain {
  readonly chain: ChainRef;
  /**
   * The chain's transaction simulator, on which a launch's build runs its create call unsent and
   * reads the token it makes.
   */
  readonly simulator: Pick<TxSimulator, "simulate">;
  /** The chain's wrapped coin, by which four.meme's public config names a raise in the coin. */
  readonly wrappedCoin: AssetRef;
  /** four.meme's name of the chain in its API, such as `BSC`. */
  readonly apiNetwork: string;
}

/** What four.meme's launches are made from: its API, the time, and the chains. */
export interface FourmemeLaunchOptions {
  /** Reaches four.meme's own API, which signs a launch's create call. */
  readonly http: Http;
  /** The time a launch's create request names. */
  readonly clock: Clock;
  readonly chains: readonly FourmemeLaunchChain[];
}

/**
 * What the four.meme venue is made from: the chains it trades on, who hears its refusals, and
 * what its launches need.
 */
export interface FourmemeOptions {
  /**
   * Each chain with its coin, the quote tokens of the curves the venue trades besides the coin,
   * from the chain registry (on BNB Smart Chain, USDT and USD1), and the RPC failover
   * through which the venue reads four.meme's contracts by `eth_call`.
   */
  readonly chains: readonly CurveChain[];
  /**
   * Told each refusal of a four.meme token's trade with its reason, such as for a log line: every
   * reason but a pair the venue does not trade and a token neither TokenManager holds.
   */
  readonly onRefusal?: (refusal: FourmemeRefusal) => void;
  /** What launches need; absent, the venue launches no token. */
  readonly launches?: FourmemeLaunchOptions;
}
