import {
  accountRefSchema,
  type DecodedEffect,
  err,
  ok,
  type Result,
  type TxDraft,
} from "@binference/plugin-sdk";
import { type CurveChainSetup, curveAssetOf, decodeEvmDraft } from "@binference/plugin-sdk/evm";
import { type Address, isAddressEqual, zeroAddress } from "viem";
import { type BuyCall, type SellCall, tradeCallOf } from "../manager/manager-calls.js";
import { leastNetAt } from "../quote/curve-math.js";
import { pairKeyOf, saleKeyOf, type VenueParts } from "../venue-parts.js";

const unknown = err("unknown_call");

/** A trade call read from a draft, with the accounts that send and take it and its value. */
interface ReadCall {
  readonly setup: CurveChainSetup;
  readonly from: Address;
  readonly to: Address;
  readonly value: bigint;
}

// A buy spends its funds of the curve's quote asset, the coin only as the call's value, and pays
// its sender the tokens.
function buyEffect(read: ReadCall, call: BuyCall, parts: VenueParts) {
  const { setup, from, to, value } = read;
  const pair = parts.pairs.get(pairKeyOf(setup.chain, call.token));
  const sendsExactly = pair?.quote === zeroAddress ? value === call.funds : value === 0n;
  if (pair === undefined || !isAddressEqual(pair.manager, to) || !sendsExactly) {
    return unknown;
  }
  return ok({
    recipient: accountRefSchema.parse(`${setup.chain}:${from}`),
    amountIn: { asset: curveAssetOf(pair.quote, setup), base: call.funds },
    minOut: { asset: curveAssetOf(call.token, setup), base: call.minAmount },
  });
}

// A sale pays its sender at least the least its gross minimum nets at the rates its build used, and
// names the sender, who pays no router fee, as its fee recipient.
function saleEffect(read: ReadCall, call: SellCall, parts: VenueParts) {
  const { setup, from, to, value } = read;
  const built = parts.sales.get(saleKeyOf(setup.chain, call));
  const isOwn = built !== undefined && isAddressEqual(built.manager, to);
  if (built === undefined || !isOwn || value !== 0n || !isAddressEqual(call.feeRecipient, from)) {
    return unknown;
  }
  return ok({
    recipient: accountRefSchema.parse(`${setup.chain}:${from}`),
    amountIn: { asset: curveAssetOf(call.token, setup), base: call.amount },
    minOut: {
      asset: curveAssetOf(built.quote, setup),
      base: leastNetAt(call.minFunds, built.rates),
    },
  });
}

/**
 * Reads what a TokenManager2 trade call does from the draft's bytes and the facts the venue kept
 * when it quoted or built: TokenManager2 pays the account that calls it, so the recipient is the
 * draft's sender, and the call carries no deadline. A buy's quote asset, which its bytes do not
 * name, is the one the venue read for its token; a sale's least net is the least its gross
 * minimum nets at the rates its build used. A draft on a chain the venue does not trade on, a
 * call that is no plain buy or sale, one to another contract than the TokenManager2 the venue read
 * the token on, a coin sent other than a coin buy's funds, a router fee's recipient other than the
 * sender, and a call for a token or sale the venue never read or built are `unknown_call`.
 */
export function decodeTrade(
  draft: TxDraft,
  parts: VenueParts,
): Result<DecodedEffect, "unknown_call"> {
  const setup = parts.setups.get(draft.chain);
  const decoded = decodeEvmDraft(draft);
  const call = decoded.ok ? tradeCallOf(decoded.value.data) : undefined;
  if (setup === undefined || !decoded.ok || call === undefined) {
    return unknown;
  }
  const { from, to, value } = decoded.value;
  const read = { setup, from, to, value };
  return call.kind === "buy" ? buyEffect(read, call, parts) : saleEffect(read, call, parts);
}
