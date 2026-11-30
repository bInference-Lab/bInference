import { accountRefSchema, type LaunchOptionValue } from "@binference/plugin-sdk";
import { describe, expect, it } from "vitest";
import { bscChain } from "../testing/manager-fixtures.js";
import { apiTaxInfoOf, checkFourmemeOptions } from "./launch-settings.js";

const recipient = accountRefSchema.parse(`${bscChain}:0x1234567890123456789012345678901234567890`);

const tax: Readonly<Record<string, LaunchOptionValue>> = {
  label: "meme",
  antiSniperFee: false,
  buyTaxBps: 500,
  sellTaxBps: 100,
  burnShareBps: 5_000,
  recipientShareBps: 2_000,
  dividendShareBps: 3_000,
  taxRecipient: recipient,
  dividendMinimum: 200_000,
};

// The settings a case gives, those it sets to undefined left out.
function givenOf(
  options: Readonly<Record<string, LaunchOptionValue | undefined>>,
): Readonly<Record<string, LaunchOptionValue>> {
  return Object.fromEntries(
    Object.entries(options).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    ),
  );
}

describe("the settings of a fourmeme launch", () => {
  it("take a plain token, and a tax whose every part goes together", () => {
    expect(checkFourmemeOptions({ label: "ai", antiSniperFee: true })).toBe(true);
    expect(checkFourmemeOptions(tax)).toBe(true);
  });

  it.each([
    ["a buy rate of 0", { ...tax, buyTaxBps: 0 }, "tax_rate"],
    ["a rate the API does not offer", { ...tax, sellTaxBps: 200 }, "tax_rate"],
    ["one side alone", { ...tax, sellTaxBps: undefined }, "tax_rate"],
    ["shares with no rates", { burnShareBps: 10_000 }, "tax_rate"],
    ["shares that do not add up", { ...tax, burnShareBps: 4_000 }, "tax_shares"],
    ["a share of 0", { ...tax, burnShareBps: 0, liquidityShareBps: 5_000 }, "tax_shares"],
    [
      "a share of a part percent",
      { ...tax, burnShareBps: 4_950, liquidityShareBps: 50 },
      "tax_shares",
    ],
    ["a recipient share with no recipient", { ...tax, taxRecipient: undefined }, "tax_shares"],
    [
      "a recipient with no share",
      { ...tax, recipientShareBps: undefined, burnShareBps: 7_000 },
      "tax_shares",
    ],
    ["a minimum of another form", { ...tax, dividendMinimum: 150_000 }, "dividend_minimum"],
    ["a minimum under 10,000", { ...tax, dividendMinimum: 1_000 }, "dividend_minimum"],
    [
      "a dividend share with no minimum",
      { ...tax, dividendMinimum: undefined },
      "dividend_minimum",
    ],
  ] as const)("refuse %s", (_name, options, refusal) => {
    expect(checkFourmemeOptions(givenOf(options))).toBe(refusal);
  });

  it("go to the API as whole percents, with a recipient address and the holders' minimum", () => {
    expect(apiTaxInfoOf(tax)).toStrictEqual({
      feeRate: 5,
      feeRateSell: 1,
      burnRate: 50,
      divideRate: 30,
      liquidityRate: 0,
      recipientRate: 20,
      recipientAddress: "0x1234567890123456789012345678901234567890",
      minSharing: 200_000,
    });
    expect(apiTaxInfoOf({ label: "meme", antiSniperFee: false })).toBeUndefined();
  });
});
