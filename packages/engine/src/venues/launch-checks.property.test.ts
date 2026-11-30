import {
  accountRefSchema,
  assetRefSchema,
  type DecodedLaunch,
  writtenWordsOf,
} from "@binference/chain";
import {
  createFakeFamily,
  createFakeLauncher,
  decodeFakeLaunchLock,
  fakeDraft,
  fakeLaunchData,
  fakeLockData,
} from "@binference/chain/testing";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkLaunchSteps, type LaunchBounds, readLaunchSteps } from "./launch-checks.js";

const wallet = accountRefSchema.parse("fake:1:0x0000000c");
const router = accountRefSchema.parse("fake:1:0x0000000d");
const coin = assetRefSchema.parse("fake:1/slip44:1");
const token = assetRefSchema.parse("fake:1/token:0x000000e1");
const family = createFakeFamily();
const readers = { family, launcher: createFakeLauncher() };
const spend = { asset: coin, base: 50n };

const bounds: LaunchBounds = {
  wallet,
  contracts: [router],
  nativeAsset: coin,
  name: "Moon Cat",
  symbol: "MCAT",
  pair: coin,
  metadataUri: "ipfs://fake-1",
  words: writtenWordsOf({}),
  mustWriteWords: false,
  fee: { asset: coin, base: 0n },
  firstBuy: spend,
  options: {},
  token,
  family,
  nowMs: 1_800_000_000_000,
};

// The create call's verdict when it writes `minOut` for a first buy the host holds to `minOutBase`.
function verdictOf(
  minOut: bigint,
  launch: { readonly minOutBase: bigint; readonly noMin: boolean },
) {
  const decoded: DecodedLaunch = {
    token,
    name: bounds.name,
    symbol: bounds.symbol,
    metadataUri: "ipfs://fake-1",
    pair: coin,
    feeBase: 0n,
    firstBuy: { spend, minOut, recipient: wallet },
    options: {},
  };
  const draft = fakeDraft(wallet, { to: "0x0000000d", value: 50n, data: fakeLaunchData(decoded) });
  const steps = readLaunchSteps([draft], readers);
  const checked = { ...bounds, minOutBase: launch.minOutBase, noFirstBuyMin: launch.noMin };
  return steps.ok ? checkLaunchSteps(steps.value, checked).ok : false;
}

const amount = fc.bigInt({ min: 0n, max: 10n ** 30n });

describe("the first buy's minimum in a launch's create call", () => {
  it("binds a launcher that does not declare its first buy carries none", () => {
    fc.assert(
      fc.property(amount, amount, (minOut, minOutBase) => {
        expect(verdictOf(minOut, { minOutBase, noMin: false })).toBe(minOut >= minOutBase);
      }),
    );
  });

  it("leaves to the simulation the first buy of a launcher that declares it (decision 0270)", () => {
    fc.assert(
      fc.property(amount, amount, (minOut, minOutBase) => {
        expect(verdictOf(minOut, { minOutBase, noMin: true })).toBe(true);
      }),
    );
  });
});

// The verdict on a create call that lapses `offsetMs` after now.
function lapseVerdictOf(offsetMs: number): boolean {
  const decoded: DecodedLaunch = {
    token,
    name: bounds.name,
    symbol: bounds.symbol,
    metadataUri: "ipfs://fake-1",
    pair: coin,
    feeBase: 0n,
    firstBuy: { spend, minOut: 0n, recipient: wallet },
    options: {},
    lapsesAtMs: bounds.nowMs + offsetMs,
  };
  const draft = fakeDraft(wallet, { to: "0x0000000d", value: 50n, data: fakeLaunchData(decoded) });
  const steps = readLaunchSteps([draft], readers);
  return steps.ok && checkLaunchSteps(steps.value, { ...bounds, minOutBase: 0n }).ok;
}

// A lapse after now and at most 100 seconds away, which the host reads.
const isWithinWindow = (offsetMs: number): boolean => offsetMs > 0 && offsetMs <= 100_000;

describe("the lapse of a create call (decision 0479)", () => {
  it("passes exactly a lapse after now and at most 100 seconds away", () => {
    fc.assert(
      fc.property(fc.integer({ min: -bounds.nowMs + 1, max: 10_000_000 }), (offsetMs) => {
        expect(lapseVerdictOf(offsetMs)).toBe(isWithinWindow(offsetMs));
      }),
    );
  });
});

/** A lock's fee and value, and the create call's fee and value, as a plan writes them. */
interface PaidPlan {
  readonly lockFee: bigint;
  readonly lockValue: bigint;
  readonly createFee: bigint;
  readonly createValue: bigint;
}

// The verdict on a lock then a create call against a quoted fee, the coin first buy of 50.
function lockedVerdictOf(paid: PaidPlan, quotedFee: bigint): boolean {
  const decoded: DecodedLaunch = {
    token,
    name: bounds.name,
    symbol: bounds.symbol,
    metadataUri: "ipfs://fake-1",
    pair: coin,
    feeBase: paid.createFee,
    firstBuy: { spend, minOut: 0n, recipient: wallet },
    options: {},
  };
  const lock = { token, feeBase: paid.lockFee };
  const drafts = [
    fakeDraft(wallet, { to: "0x0000000d", value: paid.lockValue, data: fakeLockData(lock) }),
    fakeDraft(wallet, { to: "0x0000000d", value: paid.createValue, data: fakeLaunchData(decoded) }),
  ];
  const launcher = {
    ...createFakeLauncher(),
    decodeLaunchLock: decodeFakeLaunchLock,
    lockSetting: "saltLock",
  };
  const steps = readLaunchSteps(drafts, { family, launcher });
  const checked = {
    ...bounds,
    fee: { asset: coin, base: quotedFee },
    options: { saltLock: true },
    noFirstBuyMin: true,
    lockSetting: "saltLock",
  };
  return steps.ok && checkLaunchSteps(steps.value, checked).ok;
}

const fee = fc.bigInt({ min: 0n, max: 10n ** 20n });

// The oracle: the lock pays the whole quoted fee and the create call none, and each step's value
// is its part, the create call's with the coin first buy of 50.
const isPaidRight = (paid: PaidPlan, quoted: bigint): boolean =>
  paid.lockFee === quoted &&
  paid.createFee === 0n &&
  paid.lockValue === paid.lockFee &&
  paid.createValue === paid.createFee + 50n;

describe("the fee a launch's lock and create call pay (decision 0480)", () => {
  it("passes exactly when the lock pays the quoted fee and the create call none of it", () => {
    fc.assert(
      fc.property(
        fc.record({ lockFee: fee, lockValue: fee, createFee: fee, extra: fee, quoted: fee }),
        ({ lockFee, lockValue, createFee, extra, quoted }) => {
          const createValue = createFee + 50n + extra;
          const paid = { lockFee, lockValue, createFee, createValue };
          expect(lockedVerdictOf(paid, quoted)).toBe(isPaidRight(paid, quoted));
        },
      ),
    );
  });

  it("refuses every other split of the quoted fee between the lock and the create call", () => {
    fc.assert(
      fc.property(fee, fc.bigInt({ min: 1n, max: 10n ** 20n }), (lockFee, createFee) => {
        const paid = { lockFee, lockValue: lockFee, createFee, createValue: createFee + 50n };
        expect(lockedVerdictOf(paid, lockFee + createFee)).toBe(false);
      }),
    );
  });
});
