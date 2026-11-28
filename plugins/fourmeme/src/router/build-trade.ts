import {
  accountRefSchema,
  BinferenceError,
  type BuildRequest,
  type TxDraft,
} from "@binference/plugin-sdk";
import {
  type CurveChainSetup,
  type CurveSide,
  encodeEvmApproval,
  encodeEvmDraft,
} from "@binference/plugin-sdk/evm";
import { type Address, zeroAddress } from "viem";
import { addressOf, contractOf, managerName } from "../fourmeme-contracts.js";
import { type BuyCall, type SellCall, tradeCallData } from "../manager/manager-calls.js";
import { grossForNet } from "../quote/curve-math.js";
import { soldAmountOf } from "../quote/sale-quote.js";
import { tradeRecordOf } from "../quote/trade-record.js";
import { curveTradeOf, pairKeyOf, saleKeyOf, type VenueParts } from "../venue-parts.js";

function refuse(message: string): BinferenceError {
  return new BinferenceError({ code: "fourmeme.no_route", message });
}

/** What a trade's build makes its call from. */
interface Built {
  readonly request: BuildRequest;
  readonly setup: CurveChainSetup;
  readonly side: CurveSide;
  readonly manager: Address;
}

function draftOf(built: Built, call: BuyCall | SellCall, value: bigint): TxDraft {
  const to = accountRefSchema.parse(`${built.setup.chain}:${built.manager}`);
  return encodeEvmDraft({ from: built.request.wallet, to, value, data: tradeCallData(call) });
}

// A buy spends the input whole: the coin as the call's value, a token after its exact approval.
function buyDrafts(built: Built): readonly TxDraft[] {
  const { request, side, manager } = built;
  const funds = request.amountIn.base;
  const call: BuyCall = { kind: "buy", token: side.token, funds, minAmount: request.minOut.base };
  if (side.inputToken === zeroAddress) {
    return [draftOf(built, call, funds)];
  }
  const approval = { wallet: request.wallet, token: side.inputToken, spender: manager };
  return [encodeEvmApproval({ ...approval, amountBase: funds }), draftOf(built, call, 0n)];
}

// A sale sells the input aligned down to whole gwei, after an exact approval of those tokens, and
// holds the curve's gross price to what nets the host's minimum at the rates read at the quote.
function saleDrafts(built: Built, parts: VenueParts): readonly TxDraft[] {
  const { request, setup, side, manager } = built;
  const { sale } = tradeRecordOf(request.quote.route);
  const sold = soldAmountOf(request.amountIn.base);
  const minFunds = sale === undefined ? undefined : grossForNet(request.minOut.base, sale);
  if (sale === undefined || !sold.ok || minFunds === undefined) {
    throw refuse("The quote holds no sale four.meme's curve can make of this input.");
  }
  const feeRecipient = addressOf(request.wallet);
  const call: SellCall = {
    kind: "sell",
    token: side.token,
    amount: sold.value,
    minFunds,
    feeRecipient,
  };
  parts.sales.set(saleKeyOf(setup.chain, call), { quote: side.quote, manager, rates: sale });
  const approval = { wallet: request.wallet, token: side.token, spender: manager };
  return [encodeEvmApproval({ ...approval, amountBase: sold.value }), draftOf(built, call, 0n)];
}

/**
 * Builds a quoted trade on TokenManager2's curve: a buy as one `buyTokenAMAP` call that spends
 * exactly the input, the coin as its value or a token after an exact approval, and reverts below
 * the host's minimum out; a sale as an exact approval of the input aligned down to whole gwei and
 * one `sellToken` call with no router fee, its fee recipient the wallet, that reverts while the
 * curve's gross price is below what nets the host's minimum at the quote's rates. Each pays the
 * wallet that calls it and carries no deadline; the venue declares so. A wallet on a chain the
 * venue does not trade on, a pair it cannot name, or a quote it did not make throws.
 */
export async function buildTrade(
  request: BuildRequest,
  parts: VenueParts,
  signal: AbortSignal,
): Promise<readonly TxDraft[]> {
  signal.throwIfAborted();
  const trade = curveTradeOf(parts, request);
  if (trade === undefined) {
    throw refuse("four.meme does not trade this pair on the wallet's chain here.");
  }
  const { setup, side } = trade;
  if (tradeRecordOf(request.quote.route).quote !== side.quote) {
    throw refuse("The quote names another pair than the trade.");
  }
  const manager = addressOf(contractOf(request.contracts, managerName));
  parts.pairs.set(pairKeyOf(setup.chain, side.token), { quote: side.quote, manager });
  const built: Built = { request, setup, side, manager };
  return await Promise.resolve(side.side === "buy" ? buyDrafts(built) : saleDrafts(built, parts));
}
