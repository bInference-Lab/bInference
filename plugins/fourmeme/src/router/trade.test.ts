import {
  accountRefSchema,
  type BuildRequest,
  type QuoteRequest,
  type TxDraft,
} from "@binference/plugin-sdk";
import { decodeEvmDraft, encodeEvmDraft } from "@binference/plugin-sdk/evm";
import { hostBuildRequest } from "@binference/plugin-sdk/testing";
import { encodeFunctionData, erc20Abi, type Hex, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import type { FourmemeRefusal } from "../fourmeme-options.js";
import { answerFor } from "../testing/constructed-answers.js";
import {
  answersWith,
  bnb,
  managerAddress,
  plainToken,
  recordedWallet,
  requestOf,
  scriptedManager,
  taxedToken,
  usdt,
  usdtToken,
  venueOver,
} from "../testing/manager-fixtures.js";

const live = { signal: new AbortController().signal };
const deadline = { deadlineMs: 1_800_000_060_000 };
const tenth = 10n ** 17n;
const million = 10n ** 24n;
const plainAddress = "0x8D688dEB5Ae8d730efa14ceB10e8aE96629c4444";
// As `cast calldata` writes them: a buy of the plain token for 0.1 BNB with the host's minimum,
// and a sale of a million of it whose gross minimum nets the host's minimum at a 1% fee.
const castBuy =
  "0x87f276550000000000000000000000008d688deb5ae8d730efa14ceb10e8ae96629c4444000000000000000000000000000000000000000000000000016345785d8a00000000000000000000000000000000000000000000000df90de381913852aad080";
const castSale =
  "0x06e7b98f00000000000000000000000000000000000000000000000000000000000000000000000000000000000000008d688deb5ae8d730efa14ceb10e8ae96629c444400000000000000000000000000000000000000000000d3c21bcecceda10000000000000000000000000000000000000000000000000000000014456165b11e160000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000beef";

async function built(request: QuoteRequest, venue = venueOver(scriptedManager())) {
  const quote = await venue.quote(request, live);
  if (!quote.ok) {
    throw new Error("The recorded answers gave no quote.");
  }
  const build = hostBuildRequest(request, quote.value, deadline);
  return { venue, build, drafts: await venue.build(build, live) };
}

function callOf(draft: TxDraft | undefined) {
  const call = draft === undefined ? undefined : decodeEvmDraft(draft);
  if (call?.ok !== true) {
    throw new Error("The draft is no EVM call.");
  }
  return call.value;
}

function draftAt(drafts: readonly TxDraft[], index: number): TxDraft {
  return present(drafts[index]);
}

function present(draft: TxDraft | undefined): TxDraft {
  if (draft === undefined) {
    throw new Error("The build gave no such draft.");
  }
  return draft;
}

const approvalOf = (amount: bigint): Hex =>
  encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [managerAddress, amount] });

function managerDraft(data: Hex, value: bigint): TxDraft {
  const to = accountRefSchema.parse(`eip155:56:${managerAddress}`);
  return encodeEvmDraft({ from: recordedWallet, to, value, data });
}

// The same call sent to another contract than TokenManager2.
function elsewhere(draft: TxDraft): TxDraft {
  const { value, data } = callOf(draft);
  const to = accountRefSchema.parse("eip155:56:0x000000000000000000000000000000000000dEaD");
  return encodeEvmDraft({ from: recordedWallet, to, value, data });
}

describe("a trade on TokenManager2's curve", () => {
  it("buys for BNB in one buyTokenAMAP call that sends exactly the funds as its value", async () => {
    const { venue, build, drafts } = await built(
      requestOf({ asset: bnb, base: tenth }, plainToken),
    );
    expect(drafts).toHaveLength(1);
    expect(callOf(drafts[0])).toMatchObject({ to: managerAddress, value: tenth, data: castBuy });
    expect(venue.decode(draftAt(drafts, 0))).toStrictEqual({
      ok: true,
      value: { recipient: recordedWallet, amountIn: build.amountIn, minOut: build.minOut },
    });
  });

  it("buys for USDT after an exact approval of the funds to TokenManager2", async () => {
    const funds = 10n ** 19n;
    const { venue, build, drafts } = await built(
      requestOf({ asset: usdt, base: funds }, usdtToken),
    );
    const [approval, trade] = drafts;
    expect(callOf(approval)).toMatchObject({ value: 0n, data: approvalOf(funds) });
    expect(callOf(trade)).toMatchObject({ to: managerAddress, value: 0n });
    expect(venue.decode(present(trade))).toStrictEqual({
      ok: true,
      value: { recipient: recordedWallet, amountIn: build.amountIn, minOut: build.minOut },
    });
  });

  it("sells with a gross minimum that nets at least the host's minimum at the quote's rates", async () => {
    const { venue, build, drafts } = await built(
      requestOf({ asset: plainToken, base: million }, bnb),
    );
    const [approval, trade] = drafts;
    expect(callOf(approval)).toMatchObject({ data: approvalOf(million) });
    expect(callOf(trade)).toMatchObject({ to: managerAddress, value: 0n, data: castSale });
    const decoded = venue.decode(present(trade));
    expect(decoded).toStrictEqual({
      ok: true,
      value: {
        recipient: recordedWallet,
        amountIn: build.amountIn,
        minOut: { asset: bnb, base: 5_648_726_312_919_129n },
      },
    });
    expect(build.minOut.base).toBe(5_648_726_312_919_128n);
  });

  it("holds a TaxToken9 sale's gross minimum above its fee and curve tax", async () => {
    const { venue, build, drafts } = await built(
      requestOf({ asset: taxedToken, base: million }, bnb),
    );
    const decoded = venue.decode(draftAt(drafts, 1));
    expect(decoded).toMatchObject({
      ok: true,
      value: { minOut: { base: 12_067_400_368_479_053n } },
    });
    expect(build.minOut.base).toBe(12_067_400_368_479_052n);
  });

  it("sells an input aligned down to whole gwei, and approves exactly what it sells", async () => {
    const input = million + 999_999_999n;
    const { venue, drafts } = await built(requestOf({ asset: plainToken, base: input }, bnb));
    expect(callOf(drafts[0])).toMatchObject({ data: approvalOf(million) });
    expect(venue.decode(draftAt(drafts, 1))).toMatchObject({
      ok: true,
      value: { amountIn: { asset: plainToken, base: million } },
    });
  });

  it("reads no call it did not build or a token it never read, and no other shape", async () => {
    const { venue, drafts } = await built(requestOf({ asset: bnb, base: tenth }, plainToken));
    const fresh = venueOver(scriptedManager());
    const otherRecipient = encodeFunctionData({
      abi: parseAbi([
        "function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient)",
      ]),
      functionName: "sellToken",
      args: [0n, plainAddress, million, 1n, 0n, "0x000000000000000000000000000000000000dEaD"],
    });
    const unknown = { ok: false, error: "unknown_call" };
    expect(fresh.decode(draftAt(drafts, 0))).toStrictEqual(unknown);
    expect(venue.decode(managerDraft(castBuy, tenth - 1n))).toStrictEqual(unknown);
    expect(venue.decode(managerDraft(otherRecipient, 0n))).toStrictEqual(unknown);
    expect(venue.decode(managerDraft(approvalOf(1n), 0n))).toStrictEqual(unknown);
  });

  it("reads no buy or sale it built when the call goes to another contract than TokenManager2", async () => {
    const buy = await built(requestOf({ asset: bnb, base: tenth }, plainToken));
    const sale = await built(requestOf({ asset: plainToken, base: million }, bnb), buy.venue);
    const unknown = { ok: false, error: "unknown_call" };
    expect(buy.venue.decode(elsewhere(draftAt(buy.drafts, 0)))).toStrictEqual(unknown);
    expect(buy.venue.decode(elsewhere(draftAt(sale.drafts, 1)))).toStrictEqual(unknown);
    expect(buy.venue.decode(draftAt(sale.drafts, 1))).toMatchObject({ ok: true });
  });

  it("tells each refusal of a token on its curve with its reason, and none of a token neither manager holds", async () => {
    const refusals: FourmemeRefusal[] = [];
    const told = (refusal: FourmemeRefusal) => refusals.push(refusal);
    const stranger = answersWith([["getTokenInfo plain", answerFor("getTokenInfo stranger")]]);
    const unaligned = requestOf({ asset: plainToken, base: 999_999_999n }, bnb);
    const buy = requestOf({ asset: bnb, base: tenth }, plainToken);
    const noRoute = { ok: false, error: "no_route" };
    await expect(venueOver(scriptedManager(), told).quote(unaligned, live)).resolves.toStrictEqual(
      noRoute,
    );
    await expect(
      venueOver(scriptedManager(stranger), told).quote(buy, live),
    ).resolves.toStrictEqual(noRoute);
    expect(refusals).toStrictEqual([
      { chain: "eip155:56", token: plainToken, reason: "amount_too_small" },
    ]);
  });

  it("refuses to build a quote it did not make", async () => {
    const venue = venueOver(scriptedManager());
    const request = requestOf({ asset: bnb, base: tenth }, plainToken);
    const quote = { expectedOut: { asset: plainToken, base: 1n }, priceImpactBps: 0 };
    const build = { ...hostBuildRequest(request, quote as never, deadline) } as BuildRequest;
    await expect(venue.build(build, live)).rejects.toThrow(
      expect.objectContaining({ code: "fourmeme.no_route" }),
    );
  });
});
