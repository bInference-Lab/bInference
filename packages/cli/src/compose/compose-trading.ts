import type { Amount, ChainRef, PriceSource } from "@binference/chain";
import { createVenueHost, type PositionStore, type WalletFactsSource } from "@binference/engine";
import { composePrices } from "./chain-prices.js";
import type { ChainReads } from "./chain-reads.js";
import { type ComposedSimulators, composeSimulators } from "./chain-simulators.js";
import { createChainWalletFacts } from "./chain-wallet-facts.js";
import {
  type Opened,
  type Opening,
  selfHostedFeeds,
  selfHostedRatePrices,
} from "./open-engine-parts.js";
import { paperBalancesOf } from "./paper-balances.js";
import { type SelfHostedBridging, selfHostedBridging } from "./self-hosted-bridging.js";

// The simulation check asks its venue host only what the venues declare, never a venue itself.
const declarationTimeoutMs = 5_000;

/** What the self-hosted engine trades on, each part over the chains' one set of reads. */
export interface TradingParts {
  readonly reads: ReadonlyMap<ChainRef, ChainReads>;
  /** Chainlink feeds (decision 0059) and the registry's rate prices (decision 0328). */
  readonly prices: PriceSource;
  /** The install's wallets with their balances, fees and ceilings read on chain. */
  readonly wallets: WalletFactsSource;
  /** `eth_simulateV1`, and the engine's simulation check over it. */
  readonly simulators: ComposedSimulators;
  /** The positions on `engine.sqlite`. */
  readonly positions: PositionStore;
  /** What a paper portfolio starts with: config's `defaults.paper.balances`. */
  readonly paperBalances: readonly Amount[];
  /** The bridges and the readers the engine and the executor share (decision 0297). */
  readonly bridging: SelfHostedBridging;
}

/**
 * The self-hosted engine's trading parts over the chains' one set of reads: the prices,
 * the wallets' facts read on chain, the simulators, the stored positions, the paper balances and
 * the bridging parts.
 */
export function composeTrading(opening: Opening, opened: Opened): TradingParts {
  const { clock } = opening.host;
  const { config, stores, chains, reads, venues } = opened;
  const { install, intents, positions } = stores;
  return {
    reads,
    prices: composePrices(reads, {
      feeds: selfHostedFeeds(),
      rates: selfHostedRatePrices(),
      clock,
    }),
    wallets: createChainWalletFacts({ install, intents, reads, clock }),
    simulators: composeSimulators(reads, {
      chains,
      clock,
      venues: createVenueHost({ venues, chains, clock, callTimeoutMs: declarationTimeoutMs }),
    }),
    positions,
    paperBalances: paperBalancesOf(config.defaults.paper.balances, reads),
    bridging: selfHostedBridging({
      http: opening.host.http,
      clock,
      reads,
      ...(opened.relayKey === undefined ? {} : { relayKey: opened.relayKey }),
      ...(opening.host.testRelaySolver === undefined
        ? {}
        : { testRelaySolver: opening.host.testRelaySolver }),
    }),
  };
}
