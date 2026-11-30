import {
  type ChainRef,
  defineLaunchpad,
  err,
  type LaunchpadVenue,
  type QuoteRequest,
  type VenueDeclaration,
} from "@binference/plugin-sdk";
import { curveAssetOf, curveChainSetupsOf } from "@binference/plugin-sdk/evm";
import { readCurvePrice } from "./curve/read-curve-price.js";
import { readCurve } from "./curve/read-curve.js";
import { helperName, managerName } from "./fourmeme-contracts.js";
import type { FourmemeOptions } from "./fourmeme-options.js";
import { keptFacts } from "./kept-facts.js";
import { createFourmemeLauncher } from "./launch/fourmeme-launcher.js";
import { launchPartsOf } from "./launch/launch-parts.js";
import { managerEventIds } from "./launches/manager-events.js";
import { readFourmemeLaunches } from "./launches/read-launches.js";
import { createFunctionJson, tradeFunctionsJson } from "./manager/manager-calls.js";
import type { QuoteMiss } from "./quote/quote-miss.js";
import { curveQuote } from "./quote/quote-trade.js";
import { buildTrade } from "./router/build-trade.js";
import { decodeTrade } from "./router/decode-trade.js";
import { curveTradeOf, type VenueParts } from "./venue-parts.js";

// The tokens and sales a running engine keeps the facts of; the oldest goes first past it.
const keptTrades = 512;
// Misses that refuse no four.meme token: a pair the venue does not trade, or another token.
const untold: ReadonlySet<QuoteMiss> = new Set(["no_curve_trade", "not_fourmeme"]);

// Tells a refusal of a four.meme token's trade, with the token it would trade.
function tellRefusal(refused: {
  readonly parts: VenueParts;
  readonly request: QuoteRequest;
  readonly reason: QuoteMiss;
  readonly onRefusal: FourmemeOptions["onRefusal"];
}): void {
  const { parts, request, reason, onRefusal } = refused;
  const trade = curveTradeOf(parts, request);
  if (trade === undefined || onRefusal === undefined || untold.has(reason)) {
    return;
  }
  const token = curveAssetOf(trade.side.token, trade.setup);
  onRefusal({ chain: trade.setup.chain, token, reason });
}

/**
 * What the `fourmeme` launchpad declares on each chain it trades on: the registry's TokenManager2
 * and TokenManagerHelper3; TokenManager2's `buyTokenAMAP` and `sellToken`, the calls its trades
 * make, each paying the calling wallet, the sale naming the wallet as its router fee's recipient,
 * and its create call `createToken`, a launch wallet's alone (decision 0477); TokenManager2 as the
 * one spender; no deadline; and a rounding refund, since a buy pays back what
 * aligning its tokens to whole gwei rounds off its funds and a sale leaves what aligning its input
 * rounds off unsold (decision 0476). It reads no chain, so the composition root can list the
 * venue's contracts, such as for a wallet's ceiling, before it opens any RPC.
 */
export function fourmemeDeclaration(chains: readonly ChainRef[]): VenueDeclaration {
  return {
    id: "fourmeme",
    contracts: chains.map((chain) => ({
      chain,
      names: [managerName, helperName],
      calls: [
        { contract: managerName, abi: tradeFunctionsJson.buy, walletInputs: [] },
        { contract: managerName, abi: tradeFunctionsJson.sell, walletInputs: ["feeRecipient"] },
        { contract: managerName, abi: createFunctionJson, walletInputs: [], onlyWallet: "launch" },
      ],
      spenders: [managerName],
      noDeadline: true,
      refundsRounding: true,
    })),
  };
}

/**
 * Creates the `fourmeme` launchpad: buys and sells of the tokens on four.meme's classic
 * TokenManager2 curve, read through the registry's TokenManagerHelper3 by `eth_call` on each
 * chain's RPC failover (decision 0476). Its curve read says which tokens four.meme holds; its
 * quotes come from Helper3's estimates, a TaxToken9's curve tax worked out as the
 * contract takes it, and name that tax and an anti-sniper fee as tax; its price read gives the
 * price watcher Helper3's curve price of a token each block. Its launch reading gives the launch
 * feed each token TokenManager2 creates, from TokenManager2's events, completed by reads of its
 * quote asset and tax (decision 0254). It trades no first TokenManager token, no X Mode token,
 * none of another creator type; each refusal of a four.meme token is told to `onRefusal` with its
 * reason. Given its launch options, it launches plain and TaxToken9 tokens with their first buy
 * through four.meme's API and TokenManager2 (decision 0477). Bad options are a fault
 * (`fourmeme.bad_options`).
 */
export function createFourmemeVenue(options: FourmemeOptions): LaunchpadVenue {
  const parts: VenueParts = {
    setups: curveChainSetupsOf(options.chains, { id: "fourmeme", name: "four.meme" }),
    pairs: keptFacts(keptTrades),
    sales: keptFacts(keptTrades),
  };
  return defineLaunchpad({
    ...fourmemeDeclaration([...parts.setups.keys()]),
    quote: async (request, { signal }) => {
      const quote = await curveQuote(request, parts, signal);
      if (quote.ok) {
        return quote;
      }
      tellRefusal({ parts, request, reason: quote.error, onRefusal: options.onRefusal });
      return err("no_route");
    },
    build: async (request, { signal }) => buildTrade(request, parts, signal),
    decode: (draft) => decodeTrade(draft, parts),
    curve: async (request, { signal }) => readCurve(request, parts, signal),
    priceRead: async (request, { signal }) => readCurvePrice(request, parts, signal),
    launchEvents: managerEventIds,
    readLaunches: (request) => readFourmemeLaunches(request, parts),
    ...(options.launches === undefined
      ? {}
      : { launcher: createFourmemeLauncher(launchPartsOf(options.launches, parts.setups)) }),
  });
}
