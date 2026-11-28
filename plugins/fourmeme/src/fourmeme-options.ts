import type { AssetRef, ChainRef } from "@binference/plugin-sdk";
import type { CurveChain } from "@binference/plugin-sdk/evm";
import type { QuoteMiss } from "./quote/quote-miss.js";

/** Why the venue quoted no route for a four.meme token, which the host only sees as `no_route`. */
export interface FourmemeRefusal {
  readonly chain: ChainRef;
  readonly token: AssetRef;
  readonly reason: QuoteMiss;
}

/** What the four.meme venue is made from: the chains it trades on, and who hears its refusals. */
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
}
