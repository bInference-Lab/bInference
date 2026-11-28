// Basis points of a whole, and the base units of one gwei, the step TokenManager2 trades tokens in.
const whole = 10_000n;
const gwei = 1_000_000_000n;

/** A token amount aligned down to whole gwei, as TokenManager2 trades it. */
export function wholeGwei(amount: bigint): bigint {
  return (amount / gwei) * gwei;
}

/** A share of `base` in basis points, rounded up; the whole for a base of nothing. */
export function bpsUp(part: bigint, base: bigint): bigint {
  return base === 0n ? whole : (part * whole + base - 1n) / base;
}

/** `bps` basis points of `base`, rounded down, as TokenManager2 takes its fee and a curve tax. */
export function bpsOf(base: bigint, bps: bigint): bigint {
  return (base * bps) / whole;
}

/**
 * The funds whose untaxed estimate buys what a buy of `funds` buys on a curve that also takes a
 * tax: TokenManager2 spends a TaxToken9 buy's funds on the curve's price, its fee and
 * its tax, `funds / (1 + fee + tax)` on the price, while Helper3's estimate leaves the tax out.
 * Rounded down, so the estimate never names more than the buy gets.
 */
export function taxedBuyFunds(funds: bigint, rates: { feeBps: bigint; taxBps: bigint }): bigint {
  const price = (funds * whole) / (whole + rates.feeBps + rates.taxBps);
  return (price * (whole + rates.feeBps)) / whole;
}

/** What a sale of a token pays its seller, besides the curve's gross price. */
export interface SaleRates {
  /** The trading fee in basis points of the gross price, never below `minFee`. */
  readonly feeBps: bigint;
  readonly minFee: bigint;
  /** The curve tax in basis points of the gross price; 0 for a token with none. */
  readonly taxBps: bigint;
}

function divideUp(value: bigint, by: bigint): bigint {
  return (value + by - 1n) / by;
}

/**
 * The least a sale nets its seller at any gross price at or above `minGross` at these rates: what
 * a sale whose minimum is `minGross` guarantees, since TokenManager2 holds the gross price, before
 * its fee and tax, to the minimum. Each fee and tax rounds down, so a gross price 1 higher may net
 * 1 less; this bound holds for all of them.
 */
export function leastNetAt(minGross: bigint, rates: SaleRates): bigint {
  const byShare = divideUp(minGross * (whole - rates.feeBps - rates.taxBps), whole);
  const byFloor = divideUp(minGross * (whole - rates.taxBps), whole) - rates.minFee;
  const least = byShare < byFloor ? byShare : byFloor;
  return least > 0n ? least : 0n;
}

/**
 * The least gross price whose sale nets its seller at least `net` at these rates, rounded up, so
 * `leastNetAt` of it is never below `net`. Rates that take the whole price have none: undefined.
 */
export function grossForNet(net: bigint, rates: SaleRates): bigint | undefined {
  const kept = whole - rates.feeBps - rates.taxBps;
  const afterTax = whole - rates.taxBps;
  if (kept <= 0n) {
    return undefined;
  }
  const byShare = divideUp(net * whole, kept);
  const byFloor = divideUp((net + rates.minFee) * whole, afterTax);
  return byShare > byFloor ? byShare : byFloor;
}
