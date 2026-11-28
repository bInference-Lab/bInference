import {
  decodeFunctionResult,
  encodeErrorResult,
  encodeFunctionResult,
  type Hex,
  parseAbi,
  zeroAddress,
} from "viem";
import { recordedAnswers, recordedCall } from "./manager-fixtures.js";
import type { RecordedAnswer } from "./recorded-answers.js";

// The answers' shapes as four.meme's lite ABIs give them, to construct answers no token on its
// curve gave at the recorded block: each test that uses one says so.
const shapes = parseAbi([
  "function getTokenInfo(address token) view returns (uint256 version, address tokenManager, address quote, uint256 lastPrice, uint256 tradingFeeRate, uint256 minTradingFee, uint256 launchTime, uint256 offers, uint256 maxOffers, uint256 funds, uint256 maxFunds, bool liquidityAdded)",
  "struct TokenInfo { address base; address quote; uint256 template; uint256 totalSupply; uint256 maxOffers; uint256 maxRaising; uint256 launchTime; uint256 offers; uint256 funds; uint256 lastPrice; uint256 K; uint256 T; uint256 status; }",
  "function _tokenInfos(address token) view returns (TokenInfo info)",
  "function tryBuy(address token, uint256 amount, uint256 funds) view returns (address tokenManager, address quote, uint256 estimatedAmount, uint256 estimatedCost, uint256 estimatedFee, uint256 amountMsgValue, uint256 amountApproval, uint256 amountFunds)",
  "function feeRateBuy() view returns (uint256)",
  "struct TokenInfoEx1 { uint256 launchFee; uint256 pcFee; uint256 feeSetting; uint256 blockNumber; uint256 extraFee; }",
  "function _tokenInfoEx1s(address token) view returns (TokenInfoEx1 info)",
]);

/** The recorded answer of a call, by its label. */
export function answerFor(label: string): RecordedAnswer {
  const { to, data } = recordedCall(label);
  const answer = recordedAnswers.get(`${to.toLowerCase()}|${data}`);
  if (answer === undefined) {
    throw new Error(`No answer is recorded as ${label}.`);
  }
  return answer;
}

/** The hex result of a recorded call, by its label. */
export function answerOf(label: string): Hex {
  const answer = answerFor(label);
  if (!("result" in answer)) {
    throw new Error(`The call recorded as ${label} reverted.`);
  }
  return answer.result;
}

/** A recorded `getTokenInfo` answer with its version, manager or migration changed. */
export function infoWith(
  label: string,
  change: { readonly version?: bigint; readonly manager?: Hex },
): RecordedAnswer {
  const info = decodeFunctionResult({
    abi: shapes,
    functionName: "getTokenInfo",
    data: answerOf(label),
  });
  const [version, manager, ...rest] = info;
  return {
    result: encodeFunctionResult({
      abi: shapes,
      functionName: "getTokenInfo",
      result: [change.version ?? version, change.manager ?? manager, ...rest],
    }),
  };
}

/** A recorded `_tokenInfos` answer with its template or status changed. */
export function termsWith(
  label: string,
  change: { readonly template?: bigint; readonly status?: bigint },
): RecordedAnswer {
  const terms = decodeFunctionResult({
    abi: shapes,
    functionName: "_tokenInfos",
    data: answerOf(label),
  });
  return {
    result: encodeFunctionResult({
      abi: shapes,
      functionName: "_tokenInfos",
      result: { ...terms, ...change },
    }),
  };
}

/** A `tryBuy` answer for funds of a coin pair: the tokens, their price and their fee. */
export function tryBuyAnswer(estimate: {
  readonly amount: bigint;
  readonly cost: bigint;
  readonly fee: bigint;
  readonly funds: bigint;
}): RecordedAnswer {
  const { amount, cost, fee, funds } = estimate;
  const result = [zeroAddress, zeroAddress, amount, cost, fee, funds, 0n, funds] as const;
  return { result: encodeFunctionResult({ abi: shapes, functionName: "tryBuy", result }) };
}

/** A `_tokenInfoEx1s` answer whose `feeSetting` names an anti-sniper fee, or none at 0. */
export function feeSettingAnswer(feeSetting: bigint): RecordedAnswer {
  const info = { launchFee: 0n, pcFee: 0n, feeSetting, blockNumber: 0n, extraFee: 0n };
  return {
    result: encodeFunctionResult({ abi: shapes, functionName: "_tokenInfoEx1s", result: info }),
  };
}

/** A tax token's rate answer, in percent. */
export function taxRateAnswer(percent: bigint): RecordedAnswer {
  return {
    result: encodeFunctionResult({ abi: shapes, functionName: "feeRateBuy", result: percent }),
  };
}

/** A revert with Solidity's `Error(string)`, as TokenManager2 reverts. */
export function revertWith(reason: string): RecordedAnswer {
  return {
    revert: encodeErrorResult({
      abi: parseAbi(["error Error(string reason)"]),
      errorName: "Error",
      args: [reason],
    }),
  };
}
