import type { PriceRead, Result } from "@binference/plugin-sdk";
import { describe, expect, it } from "vitest";
import { answerOf, infoWith } from "../testing/constructed-answers.js";
import {
  answersWith,
  bnb,
  fourmemeContracts,
  migratedToken,
  plainToken,
  type ScriptedAnswers,
  scriptedManager,
  usdt,
  usdtToken,
  venueOver,
} from "../testing/manager-fixtures.js";

const live = { signal: new AbortController().signal };
const curveOf = (token: typeof plainToken, answers?: ScriptedAnswers) =>
  venueOver(scriptedManager(answers)).curve({ token, contracts: fourmemeContracts }, live);
const priceReadOf = async (token: typeof plainToken) =>
  venueOver(scriptedManager()).priceRead?.({ token, contracts: fourmemeContracts }, live);

function readValue(result: Result<PriceRead, "no_price_read"> | undefined): PriceRead {
  if (result?.ok !== true) {
    throw new Error("The venue gave no price read.");
  }
  return result.value;
}

describe("the curve read of TokenManager2", () => {
  it("holds a token on its curve with the asset it trades against", async () => {
    await expect(curveOf(plainToken)).resolves.toStrictEqual({ onCurve: true, quoteAsset: bnb });
    await expect(curveOf(usdtToken)).resolves.toStrictEqual({ onCurve: true, quoteAsset: usdt });
  });

  it("holds a first TokenManager token on its curve, which the quote then refuses (constructed)", async () => {
    const first = answersWith([
      ["getTokenInfo plain", infoWith("getTokenInfo plain", { version: 1n })],
    ]);
    await expect(curveOf(plainToken, first)).resolves.toStrictEqual({
      onCurve: true,
      quoteAsset: bnb,
    });
  });

  it("leaves a migrated token, one neither manager holds and the coin to the pools", async () => {
    const stranger = answersWith([
      ["getTokenInfo plain", { result: answerOf("getTokenInfo stranger") }],
    ]);
    await expect(curveOf(migratedToken)).resolves.toStrictEqual({ onCurve: false });
    await expect(curveOf(plainToken, stranger)).resolves.toStrictEqual({ onCurve: false });
    await expect(curveOf(bnb)).resolves.toStrictEqual({ onCurve: false });
  });

  it("prices a curve token by Helper3's last price, and replans once it leaves its curve", async () => {
    const read = readValue(await priceReadOf(plainToken));
    expect(read.quoteAsset).toBe(bnb);
    expect(read.calls).toHaveLength(1);
    expect(read.price([answerOf("getTokenInfo plain")])).toStrictEqual({
      ok: true,
      value: { numerator: 5_739_795_917n, denominator: 10n ** 18n },
    });
    expect(read.price([answerOf("getTokenInfo migrated")])).toStrictEqual({
      ok: false,
      error: "replan",
    });
    expect(read.price([answerOf("getTokenInfo usdt")])).toStrictEqual({
      ok: false,
      error: "replan",
    });
    expect(read.price(["0x12"])).toStrictEqual({ ok: false, error: "unpriced" });
    expect(read.price([undefined])).toStrictEqual({ ok: false, error: "unpriced" });
  });

  it("plans no price read for a token off its curve or the coin", async () => {
    await expect(priceReadOf(migratedToken)).resolves.toStrictEqual({
      ok: false,
      error: "no_price_read",
    });
    await expect(priceReadOf(bnb)).resolves.toStrictEqual({ ok: false, error: "no_price_read" });
  });
});
