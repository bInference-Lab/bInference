import type { JsonValue } from "@binference/plugin-sdk";
import { callAbiJson, decodeCall } from "@binference/plugin-sdk/evm";
import {
  type Address,
  decodeFunctionResult,
  encodeFunctionData,
  getAbiItem,
  type Hex,
  parseAbi,
  zeroAddress,
} from "viem";

// The parts of four.meme's TokenManager2 the venue reads and calls, as the lite ABI and interface
// of `four-meme-community/fourmeme-docs` (read at 5f7f589b) declare them, each read and run on a
// fork of BNB Smart Chain on 2026-11-28.
// - `_tokenInfos`: the token's `template` (its creator type in bits 10 to 15, X Mode in bit 16)
//   and `status` (0 while it trades on the curve). `_tokenInfoEx1s`: `feeSetting`, set for a token
//   with an anti-sniper fee.
// - `buyTokenAMAP(token, funds, minAmount)`: spends `funds` of the quote, the coin as the call's
//   value, pays the caller the tokens, aligned down to whole gwei, and pays back what that rounds
//   off; reverts `Slippage` below `minAmount`.
// - `sellToken(origin, token, amount, minFunds, feeRate, feeRecipient)`: sells a whole-gwei amount
//   (`GW` otherwise), pays the caller, and reverts `Slippage` while the curve's gross price, before
//   the fee and any tax, is below `minFunds`. The venue builds it with no router fee.
// - `createToken(args, signature)`: makes a token from the arguments four.meme's API signed for the
//   calling wallet, within 90 seconds of signing them, and buys its first buy for the caller from
//   the call's value. `_launchFee()` is its fee and `_tradingFeeRate()` the curve's trading fee in
//   basis points; `_templates(index)` names the asset a raise trades against first. The last three
//   are TokenManager2's own reads, which its implementation declares but the lite ABI leaves out.
const managerAbi = parseAbi([
  "struct TokenInfo { address base; address quote; uint256 template; uint256 totalSupply; uint256 maxOffers; uint256 maxRaising; uint256 launchTime; uint256 offers; uint256 funds; uint256 lastPrice; uint256 K; uint256 T; uint256 status; }",
  "struct TokenInfoEx1 { uint256 launchFee; uint256 pcFee; uint256 feeSetting; uint256 blockNumber; uint256 extraFee; }",
  "function _tokenInfos(address token) view returns (TokenInfo info)",
  "function _tokenInfoEx1s(address token) view returns (TokenInfoEx1 info)",
  "function buyTokenAMAP(address token, uint256 funds, uint256 minAmount) payable",
  "function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient)",
  "function createToken(bytes args, bytes signature) payable",
  "function _launchFee() view returns (uint256)",
  "function _tradingFeeRate() view returns (uint256)",
  "function _templates(uint256 index) view returns (address quote, uint256, uint256, uint256, uint256, uint256)",
]);

/** What TokenManager2 keeps of a token that tells how it trades. */
export interface TokenTerms {
  /** Bits naming the token's kind: its creator type and its modes. */
  readonly template: bigint;
  /** 0 while the token trades on its curve. */
  readonly status: bigint;
}

/** A buy for funds: what the call spends and the least it accepts, the coin sent as value. */
export interface BuyCall {
  readonly kind: "buy";
  readonly token: Address;
  readonly funds: bigint;
  readonly minAmount: bigint;
}

/** A sale with no router fee, its fee recipient the selling wallet itself. */
export interface SellCall {
  readonly kind: "sell";
  readonly token: Address;
  readonly amount: bigint;
  /** The least gross price of the curve before its fee and tax, in base units of the quote. */
  readonly minFunds: bigint;
  readonly feeRecipient: Address;
}

/** TokenManager2's `buyTokenAMAP` and `sellToken`, the venue's trade calls, as JSON ABI. */
export const tradeFunctionsJson: { readonly buy: JsonValue; readonly sell: JsonValue } = {
  buy: callAbiJson(getAbiItem({ abi: managerAbi, name: "buyTokenAMAP" })),
  sell: callAbiJson(getAbiItem({ abi: managerAbi, name: "sellToken" })),
};

/** TokenManager2's `createToken`, the venue's create call, as JSON ABI. */
export const createFunctionJson: JsonValue = callAbiJson(
  getAbiItem({ abi: managerAbi, name: "createToken" }),
);

/** A create call: the arguments four.meme's API signed, and its signature. */
export interface CreateCall {
  readonly args: Hex;
  readonly signature: Hex;
}

/** The calldata of `createToken(args, signature)`. */
export function createCallData(call: CreateCall): Hex {
  const args = [call.args, call.signature] as const;
  return encodeFunctionData({ abi: managerAbi, functionName: "createToken", args });
}

/** Reads a create call from calldata; any other function is undefined. */
export function createCallOf(data: Hex): CreateCall | undefined {
  const decoded = decodeCall(managerAbi, data);
  if (!decoded.ok || decoded.value.functionName !== "createToken") {
    return undefined;
  }
  const [args, signature] = decoded.value.args;
  return { args, signature };
}

/** The calldata of TokenManager2's `_launchFee()` and `_tradingFeeRate()`. */
export const launchRateCallData: { readonly fee: Hex; readonly tradingFee: Hex } = {
  fee: encodeFunctionData({ abi: managerAbi, functionName: "_launchFee" }),
  tradingFee: encodeFunctionData({ abi: managerAbi, functionName: "_tradingFeeRate" }),
};

/** Reads `_launchFee()`'s answer; one outside its shape throws. */
export function launchFeeOf(data: Hex): bigint {
  return decodeFunctionResult({ abi: managerAbi, functionName: "_launchFee", data });
}

/** Reads `_tradingFeeRate()`'s answer, in basis points; one outside its shape throws. */
export function tradingFeeRateOf(data: Hex): bigint {
  return decodeFunctionResult({ abi: managerAbi, functionName: "_tradingFeeRate", data });
}

/** The calldata of `_templates(index)`. */
export function templateCallData(index: number): Hex {
  const args = [BigInt(index)] as const;
  return encodeFunctionData({ abi: managerAbi, functionName: "_templates", args });
}

/** Reads the asset a template raises, its first word; one outside its shape throws. */
export function templateQuoteOf(data: Hex): Address {
  const [quote] = decodeFunctionResult({ abi: managerAbi, functionName: "_templates", data });
  return quote;
}

/** The calldata of `_tokenInfos(token)`. */
export function tokenTermsCallData(token: Address): Hex {
  return encodeFunctionData({ abi: managerAbi, functionName: "_tokenInfos", args: [token] });
}

/** Reads `_tokenInfos`'s answer; one outside its shape throws viem's decoding error. */
export function tokenTermsOf(data: Hex): TokenTerms {
  const info = decodeFunctionResult({ abi: managerAbi, functionName: "_tokenInfos", data });
  return { template: info.template, status: info.status };
}

/** The calldata of `_tokenInfoEx1s(token)`. */
export function feeSettingCallData(token: Address): Hex {
  return encodeFunctionData({ abi: managerAbi, functionName: "_tokenInfoEx1s", args: [token] });
}

/** Reads `_tokenInfoEx1s`'s `feeSetting`; an answer outside its shape throws. */
export function feeSettingOf(data: Hex): bigint {
  return decodeFunctionResult({ abi: managerAbi, functionName: "_tokenInfoEx1s", data }).feeSetting;
}

/** The calldata of a trade call, in the one shape the venue builds. */
export function tradeCallData(call: BuyCall | SellCall): Hex {
  if (call.kind === "buy") {
    const args = [call.token, call.funds, call.minAmount] as const;
    return encodeFunctionData({ abi: managerAbi, functionName: "buyTokenAMAP", args });
  }
  const args = [0n, call.token, call.amount, call.minFunds, 0n, call.feeRecipient] as const;
  return encodeFunctionData({ abi: managerAbi, functionName: "sellToken", args });
}

/**
 * Reads a trade call from calldata. Any other function, a sale from another origin or with a
 * router fee, and a trade of the coin or of nothing are undefined.
 */
export function tradeCallOf(data: Hex): BuyCall | SellCall | undefined {
  const decoded = decodeCall(managerAbi, data);
  if (!decoded.ok) {
    return undefined;
  }
  const { functionName, args } = decoded.value;
  if (functionName === "buyTokenAMAP") {
    const [token, funds, minAmount] = args;
    return token === zeroAddress || funds === 0n
      ? undefined
      : { kind: "buy", token, funds, minAmount };
  }
  if (functionName !== "sellToken") {
    return undefined;
  }
  const [origin, token, amount, minFunds, feeRate, feeRecipient] = args;
  const isPlain = origin === 0n && feeRate === 0n && token !== zeroAddress && amount > 0n;
  return isPlain ? { kind: "sell", token, amount, minFunds, feeRecipient } : undefined;
}
