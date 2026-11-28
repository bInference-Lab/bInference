import { type Address, decodeFunctionResult, encodeFunctionData, type Hex, parseAbi } from "viem";

// The parts of four.meme's TokenManagerHelper3 and of its tax tokens the venue reads, as the lite
// ABIs and interfaces of `four-meme-community/fourmeme-docs` (read at 5f7f589b) declare them, each
// read on BNB Smart Chain on 2026-11-28.
// - `getTokenInfo`: a token's version, manager, quote and curve. A token neither manager holds
//   answers zeros, never a revert.
// - `tryBuy` with an amount of 0 estimates a buy for funds; `trySell` a sale. Neither takes the
//   curve tax of a TaxToken9, which the venue works out itself.
// - A TaxToken9's `feeRateBuy` and `feeRateSell`: its curve tax, in percent.
const helperAbi = parseAbi([
  "function getTokenInfo(address token) view returns (uint256 version, address tokenManager, address quote, uint256 lastPrice, uint256 tradingFeeRate, uint256 minTradingFee, uint256 launchTime, uint256 offers, uint256 maxOffers, uint256 funds, uint256 maxFunds, bool liquidityAdded)",
  "function tryBuy(address token, uint256 amount, uint256 funds) view returns (address tokenManager, address quote, uint256 estimatedAmount, uint256 estimatedCost, uint256 estimatedFee, uint256 amountMsgValue, uint256 amountApproval, uint256 amountFunds)",
  "function trySell(address token, uint256 amount) view returns (address tokenManager, address quote, uint256 funds, uint256 fee)",
  "function feeRateBuy() view returns (uint256)",
  "function feeRateSell() view returns (uint256)",
]);

/** What Helper3 tells of a token: its manager, its quote and its curve now. */
export interface TokenInfo {
  /** 1 for the first TokenManager, 2 for TokenManager2, 0 for a token neither holds. */
  readonly version: bigint;
  readonly manager: Address;
  /** The asset the curve trades against; the zero address for the chain's coin. */
  readonly quote: Address;
  /** Base units of the quote for one whole token (10^18 base units), as the last trade left it. */
  readonly lastPrice: bigint;
  /** The manager's trading fee, in basis points of the curve's price. */
  readonly feeBps: bigint;
  /** The least trading fee, in base units of the quote. */
  readonly minFee: bigint;
  /** The tokens the curve still sells, and all it sells before the token migrates. */
  readonly offers: bigint;
  readonly maxOffers: bigint;
  /** The token left its curve for a pool. */
  readonly liquidityAdded: boolean;
}

/** Helper3's estimate of a buy for funds, before any curve tax. */
export interface BuyEstimate {
  /** The tokens bought, in base units. */
  readonly amount: bigint;
  /** The curve's price of those tokens, before the fee. */
  readonly cost: bigint;
  /** The trading fee, an anti-sniper fee included. */
  readonly fee: bigint;
}

/** Helper3's estimate of a sale, before any curve tax. */
export interface SaleEstimate {
  /** What the seller gets: the curve's price of the tokens less the fee. */
  readonly funds: bigint;
  readonly fee: bigint;
}

/** The side whose curve tax a tax token's rate names. */
export type TaxSide = "buy" | "sell";

/** The calldata of `getTokenInfo(token)`. */
export function tokenInfoCallData(token: Address): Hex {
  return encodeFunctionData({ abi: helperAbi, functionName: "getTokenInfo", args: [token] });
}

/** Reads `getTokenInfo`'s answer; one outside its shape throws viem's decoding error. */
export function tokenInfoOf(data: Hex): TokenInfo {
  const [version, manager, quote, lastPrice, feeBps, minFee, , offers, maxOffers, , , added] =
    decodeFunctionResult({ abi: helperAbi, functionName: "getTokenInfo", data });
  return {
    version,
    manager,
    quote,
    lastPrice,
    feeBps,
    minFee,
    offers,
    maxOffers,
    liquidityAdded: added,
  };
}

/** The calldata of `tryBuy(token, 0, funds)`, a buy for funds. */
export function tryBuyCallData(token: Address, funds: bigint): Hex {
  return encodeFunctionData({ abi: helperAbi, functionName: "tryBuy", args: [token, 0n, funds] });
}

/** Reads `tryBuy`'s answer; one outside its shape throws viem's decoding error. */
export function buyEstimateOf(data: Hex): BuyEstimate {
  const [, , amount, cost, fee] = decodeFunctionResult({
    abi: helperAbi,
    functionName: "tryBuy",
    data,
  });
  return { amount, cost, fee };
}

/** The calldata of `trySell(token, amount)`. */
export function trySellCallData(token: Address, amount: bigint): Hex {
  return encodeFunctionData({ abi: helperAbi, functionName: "trySell", args: [token, amount] });
}

/** Reads `trySell`'s answer; one outside its shape throws viem's decoding error. */
export function saleEstimateOf(data: Hex): SaleEstimate {
  const [, , funds, fee] = decodeFunctionResult({ abi: helperAbi, functionName: "trySell", data });
  return { funds, fee };
}

const taxFunctions = { buy: "feeRateBuy", sell: "feeRateSell" } as const;

/** The calldata of a tax token's `feeRateBuy()` or `feeRateSell()`. */
export function taxRateCallData(side: TaxSide): Hex {
  return encodeFunctionData({ abi: helperAbi, functionName: taxFunctions[side] });
}

/** Reads a tax rate's answer, in percent; one outside its shape throws viem's decoding error. */
export function taxRateOf(side: TaxSide, data: Hex): bigint {
  return decodeFunctionResult({ abi: helperAbi, functionName: taxFunctions[side], data });
}
