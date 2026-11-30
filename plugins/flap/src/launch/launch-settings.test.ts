import { describe, expect, it } from "vitest";
import { testLaunch, testOwner } from "../testing/launch-fixtures.js";
import { flapLaunchOptionsOf, flapOptionsRefusal, flapSettingsOf } from "./launch-settings.js";

const taxed = testLaunch.options;
const plain = { tokenKind: "plain", dividendMinimum: 10_000, saltLock: false, agentGate: false };
const zero = "eip155:56:0x0000000000000000000000000000000000000000";

describe("the settings of a Flap launch", () => {
  it("take the dividend tokens' words as choices beside the token itself, shown by their symbols", () => {
    const symbols = new Map([
      ["cake", "Cake"],
      ["usdt", "USDT"],
    ]);
    const options = flapLaunchOptionsOf(["cake", "usdt"], symbols);
    expect(options.find((option) => option.name === "dividendToken")).toMatchObject({
      choices: ["self", "cake", "usdt"],
      choiceLabels: { cake: "Cake", usdt: "USDT" },
    });
  });

  it.each([
    ["a taxed token with the tax and its recipient", taxed],
    ["a plain token with its dividend minimum", plain],
    [
      "a plain token with every share 0, as the defaults fill them",
      { ...plain, burnShareBps: 0, dividendShareBps: 0, liquidityShareBps: 0 },
    ],
    [
      "a recipient named with the whole tax burned, as decision 0271 took it",
      { ...taxed, burnShareBps: 10_000 },
    ],
    [
      "an anti-farmer wait a day before a two-day tax ends",
      { ...taxed, taxDays: 2, antiFarmerHours: 24 },
    ],
    [
      "an anti-farmer wait a day before a 30-day tax ends",
      { ...taxed, taxDays: 30, antiFarmerHours: 696 },
    ],
    [
      "a taxed token whose shares leave nothing for a recipient",
      {
        ...taxed,
        taxRecipient: undefined,
        burnShareBps: 4_000,
        dividendShareBps: 5_000,
        liquidityShareBps: 1_000,
        dividendMinimum: 10_000,
      },
    ],
    [
      "dividends in the token itself, an anti-farmer wait and a commission",
      {
        ...taxed,
        dividendShareBps: 5_000,
        dividendMinimum: 20_000,
        dividendToken: "self",
        antiFarmerHours: 24,
        commissionReceiver: testOwner,
      },
    ],
  ])("are taken together for %s", (_name, options) => {
    expect(flapOptionsRefusal(defined(options))).toBe(true);
  });

  it.each([
    ["a taxed token with no tax days", { ...taxed, taxDays: undefined }, "tax_needed"],
    ["a taxed token with no sell tax", { ...taxed, sellTaxBps: undefined }, "tax_needed"],
    ["no tax on either side", { ...taxed, buyTaxBps: 0, sellTaxBps: 0 }, "tax_needed"],
    ["a tax under 1%", { ...taxed, buyTaxBps: 50 }, "tax_needed"],
    ["a plain token with a tax", { ...plain, buyTaxBps: 300 }, "tax_unused"],
    ["a plain token with a commission", { ...plain, commissionReceiver: testOwner }, "tax_unused"],
    ["a plain token with a dividend token", { ...plain, dividendToken: "self" }, "tax_unused"],
    ["a plain token with a burned share", { ...plain, burnShareBps: 100 }, "tax_unused"],
    [
      "a plain token with no dividend minimum",
      { ...plain, dividendMinimum: undefined },
      "dividend_minimum_needed",
    ],
    [
      "shares over the whole tax",
      { ...taxed, burnShareBps: 6_000, liquidityShareBps: 5_000 },
      "shares_over",
    ],
    [
      "no tax recipient with some tax left",
      { ...taxed, taxRecipient: undefined },
      "recipient_needed",
    ],
    ["dividends with no minimum", { ...taxed, dividendShareBps: 2_000 }, "dividend_minimum_needed"],
    [
      "a dividend minimum with no dividends",
      { ...taxed, dividendMinimum: 10_000 },
      "dividend_unused",
    ],
    ["a dividend token with no dividends", { ...taxed, dividendToken: "cake" }, "dividend_unused"],
    [
      "a dividend minimum with a dividend share of 0",
      { ...taxed, dividendShareBps: 0, dividendMinimum: 10_000 },
      "dividend_unused",
    ],
    // The Portal's bound, read on chain: the wait ends at least a day before the tax does.
    [
      "any anti-farmer wait on a one-day tax",
      { ...taxed, taxDays: 1, antiFarmerHours: 1 },
      "anti_farmer_too_long",
    ],
    [
      "a wait an hour past a two-day tax's first day",
      { ...taxed, taxDays: 2, antiFarmerHours: 25 },
      "anti_farmer_too_long",
    ],
    [
      "a wait an hour past a 30-day tax's bound",
      { ...taxed, taxDays: 30, antiFarmerHours: 697 },
      "anti_farmer_too_long",
    ],
    ["a zero tax recipient", { ...taxed, taxRecipient: zero }, "zero_address"],
    ["a zero commission receiver", { ...taxed, commissionReceiver: zero }, "zero_address"],
  ])("are refused for %s", (_name, options, refusal) => {
    expect(flapOptionsRefusal(defined(options))).toBe(refusal);
  });

  it("read a taxed launch's tax and a plain launch's dividends, and throw on a refusal", () => {
    expect(flapSettingsOf(taxed)).toMatchObject({
      kind: "taxed",
      tax: { buyTaxBps: 300, sellTaxBps: 500, taxDays: 365, burnShareBps: 0 },
      dividendMinimum: 0,
      dividendToken: "pair",
      gate: undefined,
    });
    expect(flapSettingsOf(plain)).toMatchObject({
      kind: "plain",
      tax: undefined,
      dividendMinimum: 10_000,
    });
    expect(() => flapSettingsOf({ ...plain, buyTaxBps: 300 })).toThrow(
      expect.objectContaining({ code: "flap.bad_settings" }),
    );
  });
});

// The settings a request gives: a value left undefined is left out.
function defined(options: Readonly<Record<string, string | number | boolean | undefined>>) {
  return Object.fromEntries(
    Object.entries(options).filter(
      (entry): entry is [string, string | number | boolean] => entry[1] !== undefined,
    ),
  );
}
