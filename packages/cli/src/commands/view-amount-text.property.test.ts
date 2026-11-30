import { assetRefSchema } from "@binference/chain";
import { createFormatter } from "@binference/i18n";
import type { IntentView } from "@binference/protocol";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { viewAmountText } from "./view-amount-text.js";

const formatter = createFormatter({ locale: "en", timeZone: "UTC" });
const listed = assetRefSchema.parse("eip155:56/erc20:0x55d398326f99059fF775485246999027B3197955");
const unlisted = assetRefSchema.parse("eip155:56/erc20:0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82");

// An intent view that names only the listed asset, with its decimals and a symbol.
function viewOf(decimals: number, symbol: string): IntentView {
  return { assets: { [listed]: { decimals, symbol } } } as unknown as IntentView;
}

const base = fc.bigInt({ min: 0n, max: 10n ** 40n });

describe("an amount of an intent as the terminal shows it", () => {
  it("is the formatter's amount in the asset's decimals and its symbol, for an asset the view names", () => {
    fc.assert(
      fc.property(base, fc.integer({ min: 0, max: 36 }), (units, decimals) => {
        const text = viewAmountText(formatter, viewOf(decimals, "USDT"), {
          asset: listed,
          base: units,
        });
        expect(text).toBe(`${formatter.tokenAmount(units, decimals)} USDT`);
      }),
    );
  });

  it("is the base units and the asset's id for an asset the view does not name", () => {
    fc.assert(
      fc.property(base, (units) => {
        const text = viewAmountText(formatter, viewOf(18, "USDT"), {
          asset: unlisted,
          base: units,
        });
        expect(text).toBe(`${String(units)} ${unlisted}`);
      }),
    );
  });

  it("cuts a symbol longer than a card shows to its first 15 letters and an ellipsis", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z]{17,40}$/), (symbol) => {
        const text = viewAmountText(formatter, viewOf(0, symbol), { asset: listed, base: 1n });
        expect(text).toBe(`1 ${symbol.slice(0, 15)}…`);
      }),
    );
  });
});
