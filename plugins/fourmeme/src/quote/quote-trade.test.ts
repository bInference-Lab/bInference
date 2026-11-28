import type { QuoteRequest } from "@binference/plugin-sdk";
import { curveChainSetupsOf } from "@binference/plugin-sdk/evm";
import { type Address, getAddress } from "viem";
import { describe, expect, it } from "vitest";
import { keptFacts } from "../kept-facts.js";
import { saleEstimateOf, tryBuyCallData } from "../manager/helper-calls.js";
import {
  answerFor,
  answerOf,
  feeSettingAnswer,
  infoWith,
  revertWith,
  taxRateAnswer,
  termsWith,
  tryBuyAnswer,
} from "../testing/constructed-answers.js";
import {
  answersForCalls,
  answersWith,
  bnb,
  bscChain,
  migratedToken,
  plainToken,
  recordedCall,
  requestOf,
  type ScriptedAnswers,
  scriptedManager,
  taxedToken,
  usdt,
  usdtToken,
} from "../testing/manager-fixtures.js";
import type { RecordedAnswer } from "../testing/recorded-answers.js";
import type { VenueParts } from "../venue-parts.js";
import type { QuoteMiss } from "./quote-miss.js";
import { curveQuote } from "./quote-trade.js";

const tenth = 10n ** 17n;
const million = 10n ** 24n;
const coin = "0x0000000000000000000000000000000000000000";

function partsOver(answers?: ScriptedAnswers) {
  const rpc = scriptedManager(answers);
  const chains = [{ chain: bscChain, nativeAsset: bnb, quoteTokens: [usdt], rpc }];
  const parts: VenueParts = {
    setups: curveChainSetupsOf(chains, { id: "fourmeme", name: "four.meme" }),
    pairs: keptFacts(8),
    sales: keptFacts(8),
  };
  return { parts, rpc };
}

async function quoted(request: QuoteRequest, answers?: ScriptedAnswers) {
  return curveQuote(request, partsOver(answers).parts, new AbortController().signal);
}

const plainBuy = requestOf({ asset: bnb, base: tenth }, plainToken);

// 0.1 BNB of the plain token at a 3% fee, 2 points of it above the 1% trading fee, with 1 wei
// paid back.
const sniperFeeBuy = [
  [
    "tryBuy plain 0.1",
    tryBuyAnswer({
      amount: 10n ** 25n,
      cost: 97_087_378_640_776_699n,
      fee: 2_912_621_359_223_300n,
      funds: tenth,
    }),
  ],
] as const;
const antiSniper = ["_tokenInfoEx1s plain", feeSettingAnswer(1n)] as const;

// Helper3's estimate of a buy of the recorded 1M sale's gross price, at a fee of `feeBps`: how the
// venue measures the anti-sniper fee before it sells.
function saleProbe(feeBps: bigint) {
  const sale = saleEstimateOf(answerOf("trySell plain 1M"));
  const gross = sale.funds + sale.fee;
  const cost = (gross * 10_000n) / (10_000n + feeBps);
  const call = {
    to: recordedCall("tryBuy plain 0.1").to,
    data: tryBuyCallData(assetAddressOf(plainToken), gross),
  };
  const fee = (cost * feeBps) / 10_000n;
  return [call, tryBuyAnswer({ amount: million, cost, fee, funds: gross })] as const;
}

const assetAddressOf = (asset: string): Address => getAddress(asset.slice(-42));

/** A trade the venue quotes no route for: plain 0.1 BNB of the plain token unless it says. */
interface Unrouted {
  readonly name: string;
  readonly request?: QuoteRequest;
  readonly changes?: readonly (readonly [string, RecordedAnswer])[];
  readonly miss: QuoteMiss;
}

const caseOf = (each: Unrouted) => ({
  ...each,
  request: each.request ?? plainBuy,
  changes: each.changes ?? [],
});

describe("a quote on TokenManager2's curve", () => {
  it("buys for BNB at Helper3's estimate, its rounding refund within 1 basis point", async () => {
    await expect(quoted(plainBuy)).resolves.toStrictEqual({
      ok: true,
      value: {
        expectedOut: { asset: plainToken, base: 16_977_046_342_152_230_000_000_000n },
        priceImpactBps: 256,
        route: coin,
      },
    });
  });

  it("buys a TaxToken9 for what its funds buy after the curve tax, which it names", async () => {
    const { parts, rpc } = partsOver();
    const request = requestOf({ asset: bnb, base: tenth }, taxedToken);
    const quote = await curveQuote(request, parts, new AbortController().signal);
    expect(quote).toStrictEqual({
      ok: true,
      value: {
        expectedOut: { asset: taxedToken, base: 7_825_942_805_910_259_000_000_000n },
        priceImpactBps: 204,
        taxBps: 100,
        route: coin,
      },
    });
    // The untaxed estimate of 0.1 BNB, then of the funds that buy what 0.1 BNB buys taxed.
    const adjusted = recordedCall("tryBuy taxed adjusted");
    expect(rpc.asked).toContain(`${adjusted.to}|${adjusted.data}`);
  });

  it("buys a USDT curve's token for USDT", async () => {
    const request = requestOf({ asset: usdt, base: 10n ** 19n }, usdtToken);
    await expect(quoted(request)).resolves.toStrictEqual({
      ok: true,
      value: {
        expectedOut: { asset: usdtToken, base: 365_698_330_092_697_000_000_000n },
        priceImpactBps: 109,
        route: "0x55d398326f99059fF775485246999027B3197955",
      },
    });
  });

  it("sells at what the seller nets, and keeps the rates for the build's gross minimum", async () => {
    const plain = requestOf({ asset: plainToken, base: million }, bnb);
    await expect(quoted(plain)).resolves.toStrictEqual({
      ok: true,
      value: {
        expectedOut: { asset: bnb, base: 5_677_111_872_280_530n },
        priceImpactBps: 110,
        route: `${coin}:100:0:0`,
      },
    });
    const taxed = requestOf({ asset: taxedToken, base: million }, bnb);
    await expect(quoted(taxed)).resolves.toStrictEqual({
      ok: true,
      value: {
        expectedOut: { asset: bnb, base: 12_128_040_571_335_730n },
        priceImpactBps: 114,
        taxBps: 100,
        route: `${coin}:100:0:100`,
      },
    });
  });

  it("names an anti-sniper fee above the trading fee as the launch-window tax (constructed)", async () => {
    const quote = await quoted(plainBuy, answersWith([...sniperFeeBuy, antiSniper]));
    expect(quote).toMatchObject({ ok: true, value: { taxBps: 195, snipeTaxBps: 195 } });
  });

  it("names no launch-window tax for a fee above the trading fee of a token with no anti-sniper fee (constructed)", async () => {
    const quote = await quoted(plainBuy, answersWith(sniperFeeBuy));
    expect(quote).toMatchObject({ ok: true, value: { route: coin } });
    expect(quote).not.toHaveProperty("value.snipeTaxBps");
  });

  it("sells no token while its anti-sniper fee is above the trading fee, and sells once it is not (constructed)", async () => {
    const plainSale = requestOf({ asset: plainToken, base: million }, bnb);
    const window = answersForCalls(answersWith([antiSniper]), [saleProbe(300n)]);
    await expect(quoted(plainSale, window)).resolves.toStrictEqual({
      ok: false,
      error: "sniper_fee_sale",
    });
    const after = answersForCalls(answersWith([antiSniper]), [saleProbe(100n)]);
    await expect(quoted(plainSale, after)).resolves.toMatchObject({
      ok: true,
      value: { expectedOut: { base: 5_677_111_872_280_530n } },
    });
  });

  const unrouted: readonly Unrouted[] = [
    {
      name: "a pair of two quote assets",
      request: requestOf({ asset: bnb, base: tenth }, usdt),
      miss: "no_curve_trade",
    },
    {
      name: "a token neither manager holds",
      changes: [["getTokenInfo plain", answerFor("getTokenInfo stranger")]],
      miss: "not_fourmeme",
    },
    {
      name: "a token of the first manager",
      changes: [["getTokenInfo plain", infoWith("getTokenInfo plain", { version: 1n })]],
      miss: "first_manager",
    },
    {
      name: "a token of another manager",
      changes: [
        [
          "getTokenInfo plain",
          infoWith("getTokenInfo plain", { manager: "0x000000000000000000000000000000000000dEaD" }),
        ],
      ],
      miss: "other_manager",
    },
    {
      name: "a migrated token",
      request: requestOf({ asset: bnb, base: tenth }, migratedToken),
      miss: "migrated",
    },
    {
      name: "a curve that stopped trading",
      changes: [["_tokenInfos plain", termsWith("_tokenInfos plain", { status: 1n })]],
      miss: "not_trading",
    },
    {
      name: "a curve of another pair",
      request: requestOf({ asset: usdt, base: tenth }, plainToken),
      miss: "other_pair",
    },
    {
      name: "an X Mode token",
      changes: [["_tokenInfos plain", termsWith("_tokenInfos plain", { template: 0x1_0000n })]],
      miss: "x_mode",
    },
    {
      name: "a TaxToken of creator type 5",
      changes: [["_tokenInfos plain", termsWith("_tokenInfos plain", { template: 5n << 10n })]],
      miss: "unread_kind",
    },
    {
      name: "a TaxToken8, of which no curve held one to measure",
      changes: [["_tokenInfos plain", termsWith("_tokenInfos plain", { template: 8n << 10n })]],
      miss: "unread_kind",
    },
    {
      name: "a buy of the curve's last tokens",
      request: requestOf({ asset: bnb, base: 100n * 10n ** 18n }, plainToken),
      miss: "fills_curve",
    },
    {
      name: "a buy the helper cannot estimate",
      request: requestOf({ asset: bnb, base: 1n }, plainToken),
      miss: "estimate_reverted",
    },
    {
      name: "a sale that aligns to nothing",
      request: requestOf({ asset: plainToken, base: 999_999_999n }, bnb),
      miss: "amount_too_small",
    },
    {
      name: "a sale that leaves more than 1 basis point unsold",
      request: requestOf({ asset: plainToken, base: 1_000_500_000n }, bnb),
      miss: "amount_unaligned",
    },
    {
      name: "a buy the helper refuses by a documented reason",
      changes: [["tryBuy plain 0.1", revertWith("SO")]],
      miss: "order_too_small",
    },
  ];

  it.each(unrouted.map(caseOf))(
    "is no route for $name, constructed where it changes an answer",
    async ({ request, changes, miss }) => {
      await expect(quoted(request, answersWith(changes))).resolves.toStrictEqual({
        ok: false,
        error: miss,
      });
    },
  );

  it("refuses a buy whose rounding refund would pass 1 basis point (constructed)", async () => {
    const answer = tryBuyAnswer({
      amount: 10n ** 25n,
      cost: 98_900_000_000_000_000n,
      fee: 989_000_000_000_000n,
      funds: tenth,
    });
    await expect(
      quoted(plainBuy, answersWith([["tryBuy plain 0.1", answer]])),
    ).resolves.toStrictEqual({
      ok: false,
      error: "amount_too_small",
    });
  });

  it("throws on a tax rate above the whole trade, and on an answer outside its shape", async () => {
    const taxed = requestOf({ asset: bnb, base: tenth }, taxedToken);
    await expect(
      quoted(taxed, answersWith([["feeRateBuy taxed", taxRateAnswer(101n)]])),
    ).rejects.toThrow(expect.objectContaining({ code: "fourmeme.read_failed" }));
    await expect(
      quoted(plainBuy, answersWith([["getTokenInfo plain", { result: "0x1234" }]])),
    ).rejects.toThrow(expect.objectContaining({ code: "fourmeme.read_failed" }));
  });
});
