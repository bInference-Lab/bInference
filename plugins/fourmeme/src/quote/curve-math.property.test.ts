import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  bpsOf,
  grossForNet,
  leastNetAt,
  type SaleRates,
  taxedBuyFunds,
  wholeGwei,
} from "./curve-math.js";

const amount = fc.bigInt({ min: 0n, max: 10n ** 30n });
// A trading fee and a curve tax as TokenManager2 takes them, together below the whole sale.
const rates = fc
  .tuple(
    fc.bigInt({ min: 0n, max: 1_000n }),
    fc.bigInt({ min: 0n, max: 10n ** 18n }),
    fc.bigInt({ min: 0n, max: 1_000n }),
  )
  .map(([feeBps, minFee, taxBps]) => ({ feeBps, minFee, taxBps }));

// What TokenManager2 pays a seller at a gross price: the price less its fee, never below the least
// fee, and its tax, each rounded down.
function soldFor(gross: bigint, sale: SaleRates): bigint {
  const proportional = bpsOf(gross, sale.feeBps);
  const fee = proportional > sale.minFee ? proportional : sale.minFee;
  return gross - fee - bpsOf(gross, sale.taxBps);
}

// The rates drawn always leave the seller part of the price, so a gross minimum exists.
function grossOf(net: bigint, sale: Parameters<typeof grossForNet>[1]): bigint {
  const gross = grossForNet(net, sale);
  if (gross === undefined) {
    throw new Error("The rates take the whole price.");
  }
  return gross;
}

describe("the curve's arithmetic", () => {
  it("sets a sale's gross minimum whose every price at or above it nets at least the minimum", () => {
    fc.assert(
      fc.property(amount, rates, amount, (net, sale, above) => {
        const gross = grossOf(net, sale);
        expect(leastNetAt(gross, sale) >= net).toBe(true);
        expect(soldFor(gross + above, sale) >= leastNetAt(gross, sale)).toBe(true);
      }),
    );
  });

  it("aligns a token amount down to whole gwei by less than one gwei", () => {
    fc.assert(
      fc.property(amount, (base) => {
        const aligned = wholeGwei(base);
        expect(aligned % 1_000_000_000n).toBe(0n);
        expect(base - aligned >= 0n).toBe(true);
        expect(base - aligned < 1_000_000_000n).toBe(true);
      }),
    );
  });

  it("estimates a taxed buy for funds whose untaxed price never passes what the taxed funds pay", () => {
    fc.assert(
      fc.property(amount, rates, (funds, { feeBps, taxBps }) => {
        const untaxed = taxedBuyFunds(funds, { feeBps, taxBps });
        const price = (untaxed * 10_000n) / (10_000n + feeBps);
        expect(price + bpsOf(price, feeBps) + bpsOf(price, taxBps) <= funds).toBe(true);
      }),
    );
  });
});
