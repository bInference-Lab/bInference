import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { firstBuyOutOf, launchSale } from "./first-buy.js";

// A raise of 1 to 10^12 whole tokens of the pair, and a first buy of up to 10^30 base units.
const raise = fc.bigInt({ min: 10n ** 18n, max: 10n ** 30n }).map((maxRaising) => ({ maxRaising }));
const funds = fc.bigInt({ min: 1n, max: 10n ** 30n });
const rates = fc
  .tuple(fc.bigInt({ min: 0n, max: 1_000n }), fc.constantFrom(0n, 100n, 300n, 500n, 1_000n))
  .map(([feeBps, taxBps]) => ({ feeBps, taxBps }));

// Two first buys, the smaller first.
const ordered = fc
  .tuple(funds, funds)
  .map(([one, two]): readonly [bigint, bigint] => (one < two ? [one, two] : [two, one]));

const outOrZero = (out: bigint | undefined): bigint => out ?? 0n;

// A larger first buy gets at least what a smaller one does, unless it would take more than the
// curve sells.
const isAtLeast = (larger: bigint | undefined, smaller: bigint): boolean =>
  larger === undefined || larger >= smaller;

// A taxed first buy gets at most what the untaxed one does; an untaxed one that would take more
// than the curve sells bounds nothing.
const isAtMost = (taxed: bigint | undefined, untaxed: bigint | undefined): boolean =>
  untaxed === undefined || outOrZero(taxed) <= untaxed;

describe("a four-meme first buy's tokens at the start of its curve", () => {
  it("come in whole gwei, never more than the curve sells", () => {
    fc.assert(
      fc.property(raise, funds, rates, (start, spend, taken) => {
        const out = outOrZero(firstBuyOutOf(start, spend, taken));
        expect(out % 1_000_000_000n).toBe(0n);
        expect(out <= launchSale).toBe(true);
      }),
    );
  });

  it("never shrink as the first buy grows, nor grow as the tax does", () => {
    fc.assert(
      fc.property(raise, ordered, rates, (start, [less, more], taken) => {
        const smaller = outOrZero(firstBuyOutOf(start, less, taken));
        const taxed = { ...taken, taxBps: taken.taxBps + 100n };
        expect(isAtLeast(firstBuyOutOf(start, more, taken), smaller)).toBe(true);
        const untaxed = firstBuyOutOf(start, less, taken);
        expect(isAtMost(firstBuyOutOf(start, less, taxed), untaxed)).toBe(true);
      }),
    );
  });
});
