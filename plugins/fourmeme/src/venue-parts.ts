import {
  type AccountRef,
  accountRefParts,
  type Amount,
  type AssetRef,
  type ChainRef,
} from "@binference/plugin-sdk";
import { type CurveChainSetup, type CurveSide, curveSideOf } from "@binference/plugin-sdk/evm";
import type { Address } from "viem";
import type { KeptFacts } from "./kept-facts.js";
import type { SaleRates } from "./quote/curve-math.js";

/** A token's curve as the venue read it: its quote asset, and the TokenManager2 that trades it. */
interface TradedPair {
  readonly quote: Address;
  readonly manager: Address;
}

/** A sale the venue built: its pair, and the rates its gross minimum came from. */
interface BuiltSale extends TradedPair {
  readonly rates: SaleRates;
}

/** What the venue's reads, quote, build and decoder share. */
export interface VenueParts {
  readonly setups: ReadonlyMap<ChainRef, CurveChainSetup>;
  /**
   * The pair of each token the venue read on its curve, by `<chain>|<token>`: the asset a buy
   * call spends, which its calldata does not name, and the TokenManager2 the call must go to.
   */
  readonly pairs: KeptFacts<TradedPair>;
  /**
   * Each sale the venue built, by `<chain>|<token>|<amount>|<minFunds>`: the rates from which the
   * decoder reads back the least the sale nets.
   */
  readonly sales: KeptFacts<BuiltSale>;
}

/** The key of a token's quote asset. */
export function pairKeyOf(chain: ChainRef, token: Address): string {
  return `${chain}|${token}`;
}

/** The key of a built sale, by every term its call carries. */
export function saleKeyOf(
  chain: ChainRef,
  sale: { readonly token: Address; readonly amount: bigint; readonly minFunds: bigint },
): string {
  return `${chain}|${sale.token}|${sale.amount}|${sale.minFunds}`;
}

/** A trade on a chain the venue trades on: the chain's setup and the trade's side of a curve. */
export interface CurveTrade {
  readonly setup: CurveChainSetup;
  readonly side: CurveSide;
}

/**
 * The curve trade a request asks for from its wallet: undefined on a chain the venue does not
 * trade on, or for a pair that is no buy or sale between a token and a quote asset it serves.
 */
export function curveTradeOf(
  parts: VenueParts,
  trade: {
    readonly wallet: AccountRef;
    readonly amountIn: Amount;
    readonly assetOut: AssetRef;
  },
): CurveTrade | undefined {
  const setup = parts.setups.get(accountRefParts(trade.wallet).chain);
  const side = setup === undefined ? undefined : curveSideOf(trade, setup);
  return setup === undefined || side === undefined ? undefined : { setup, side };
}
