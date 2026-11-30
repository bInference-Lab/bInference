import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import { type RecordedCreate, recordedCreates } from "../testing/recorded-creates.js";
import { type CreateArg, createArgBytesOf, createArgOf, type Template } from "./create-arg.js";

const created = Object.entries(recordedCreates);

// The template a recorded create asked for, as four.meme's answer should write it.
function templateAsked(create: RecordedCreate): Template {
  const info = create.asked.tokenTaxInfo;
  const head = { raiseIndex: create.template, antiSniperFee: create.asked.feePlan };
  if (info === undefined) {
    return head;
  }
  const percent = (name: string): number => Number(info[name] ?? 0);
  const recipient = String(info["recipientAddress"] ?? "");
  const tax = {
    buyPercent: percent("feeRate"),
    sellPercent: percent("feeRateSell"),
    recipientPercent: percent("recipientRate"),
    dividendPercent: percent("divideRate"),
    burnPercent: percent("burnRate"),
    liquidityPercent: percent("liquidityRate"),
    giggleCharityPercent: percent("giggleCharityRate"),
    binanceCharityPercent: percent("binanceCharityRate"),
    ...(recipient === "" ? {} : { recipient: recipient as Hex }),
    ...(percent("divideRate") > 0 ? { dividendMinimum: BigInt(percent("minSharing")) } : {}),
  };
  return { ...head, tax };
}

const baseUnitsOf = (text: string): bigint => {
  const [whole = "0", fraction = ""] = text.split(".");
  return BigInt(whole) * 10n ** 18n + BigInt(fraction.padEnd(18, "0"));
};

// What every field of a recorded create's arguments must read as, from what it asked.
function readAsked(create: RecordedCreate): Omit<CreateArg, "salt" | "maxRaising"> {
  return {
    requestId: BigInt(create.tokenId),
    name: "Bnfrtest",
    symbol: "BNFT",
    totalSupply: 10n ** 27n,
    saleAmount: 8n * 10n ** 26n,
    template: templateAsked(create),
    firstBuy: baseUnitsOf(create.asked.preSale),
    signedAtS: BigInt(create.serverTime),
  };
}

// The 16 head words after the tuple's offset; the name and the symbol follow them.
const headWords = 16;
const wordAt = (index: number): number => 2 + 64 * (1 + index);

// The bytes with the last byte of one head word changed.
function tampered(bytes: Hex, word: number): Hex {
  const at = wordAt(word) + 62;
  const byte = Number.parseInt(bytes.slice(at, at + 2), 16) ^ 0x01;
  return `${bytes.slice(0, at)}${byte.toString(16).padStart(2, "0")}${bytes.slice(at + 2)}` as Hex;
}

// The bytes with the template word replaced.
function withTemplate(bytes: Hex, template: bigint): Hex {
  const word = template.toString(16).padStart(64, "0");
  return `${bytes.slice(0, wordAt(8))}${word}${bytes.slice(wordAt(9))}` as Hex;
}

const textOf = (arg: CreateArg | undefined): string =>
  JSON.stringify(arg ?? null, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );

// What each head word of the bytes reads as with its last byte changed, as text.
const tamperedReads = (bytes: Hex): readonly string[] =>
  Array.from({ length: headWords }, (_unused, word) => textOf(createArgOf(tampered(bytes, word))));

describe("the signed create arguments of TokenManager2", () => {
  it.each(created)("read every field of the recorded %s create", (_name, create) => {
    const arg = createArgOf(create.createArg);
    expect(arg).toMatchObject(readAsked(create));
    expect(arg?.salt).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it.each(created)("write the recorded %s create's bytes back exactly", (_name, create) => {
    const arg = createArgOf(create.createArg) as CreateArg;
    expect(createArgBytesOf(arg)).toBe(create.createArg);
  });

  it.each(created)(
    "read the recorded %s create with one changed byte in any word as other arguments or none",
    (_name, create) => {
      const original = textOf(createArgOf(create.createArg));
      expect(tamperedReads(create.createArg)).not.toContain(original);
    },
  );

  it("refuse trailing bytes, a word the recordings left at 0, and bytes that are no tuple", () => {
    const { createArg } = recordedCreates.plain;
    expect(createArgOf(`${createArg}00`)).toBeUndefined();
    expect(createArgOf(tampered(createArg, 6))).toBeUndefined();
    expect(createArgOf(tampered(createArg, 15))).toBeUndefined();
    expect(createArgOf("0x1234")).toBeUndefined();
  });

  it("refuse X Mode, another creator type, and a tax TokenManager2 does not take", () => {
    const { createArg } = recordedCreates.tax;
    const tax9 = 9n << 10n;
    expect(createArgOf(withTemplate(createArg, 1n << 16n))).toBeUndefined();
    expect(createArgOf(withTemplate(createArg, 5n << 10n))).toBeUndefined();
    expect(
      createArgOf(withTemplate(createArg, tax9 | (5n << 32n) | (5n << 40n) | (90n << 62n))),
    ).toBeUndefined();
    expect(
      createArgOf(withTemplate(createArg, tax9 | (2n << 32n) | (5n << 40n) | (100n << 62n))),
    ).toBeUndefined();
    expect(
      createArgOf(withTemplate(createArg, tax9 | (5n << 32n) | (5n << 40n) | (100n << 48n))),
    ).toBeUndefined();
  });
});
