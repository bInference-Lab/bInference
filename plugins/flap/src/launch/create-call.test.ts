import { getAddress, type Hex, zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import { newTokenArgsOf, newTokenCallData } from "../portal/launch-call.js";
import { newPlainTokenArgsOf, newPlainTokenCallData } from "../portal/plain-launch-call.js";
import { bscChain } from "../testing/portal-fixtures.js";
import { cakeAddress, gateCollectionAddress } from "../testing/recorded-launch-reads.js";
import { createOfArgs, newTokenArgsFor, selfDividend } from "./create-call.js";
import { gateExtensionOf } from "./gate-extension.js";
import type { FlapLaunchSettings } from "./launch-settings.js";
import { newPlainTokenArgsFor, plainOfArgs } from "./plain-call.js";

const terms = {
  name: "Moon Cat",
  symbol: "MCAT",
  meta: "bafkreibxo4udedy3sxsljj7bmrvs7aodggcj6n4m5xaxb5xtydv3fwruem",
  salt: "0xfa46d944e827c386aa1f9207cbd6e50a331ca1d51228261ac83939d2a0119f0a",
  quoteToken: zeroAddress,
  quoteAmt: 10n ** 17n,
} as const;
const owner = getAddress("0x00000000000000000000000000000000000000aa");
const tokens = new Map([["cake", cakeAddress]]);
const context = { chain: bscChain, dividendWords: ["cake"], tokens };
const account = (address: string) => `${bscChain}:${address}`;
const otherExtension: Hex = `0x${"01".repeat(32)}`;
const noBytes: Hex = "0x";
const permit: Hex = "0x01";

const tax = {
  buyTaxBps: 300,
  sellTaxBps: 500,
  taxDays: 365,
  burnShareBps: 1_000,
  dividendShareBps: 4_000,
  liquidityShareBps: 2_000,
  taxRecipient: owner,
  antiFarmerHours: 24,
  commissionReceiver: getAddress("0x00000000000000000000000000000000000000bb"),
};
const settings: FlapLaunchSettings = {
  kind: "taxed",
  tax,
  dividendMinimum: 20_000,
  dividendToken: "cake",
  gate: gateCollectionAddress,
};

describe("a taxed Flap create call", () => {
  it("writes every setting into a Tax Token V3 launch and reads them back", () => {
    const args = newTokenArgsFor(terms, settings, tokens);
    expect(args).toMatchObject({
      buyTaxRate: 300,
      sellTaxRate: 500,
      beneficiary: owner,
      mktBps: 3_000,
      deflationBps: 1_000,
      dividendBps: 4_000,
      lpBps: 2_000,
      minimumShareBalance: 20_000n * 10n ** 18n,
      dividendToken: cakeAddress,
      taxDuration: 31_536_000n,
      antiFarmerDuration: 86_400n,
      commissionReceiver: tax.commissionReceiver,
      tokenVersion: 6,
      migratorType: 1,
      ...gateExtensionOf(gateCollectionAddress),
    });
    expect(newTokenArgsOf(newTokenCallData(args))).toStrictEqual(args);
    expect(createOfArgs(args, context)).toStrictEqual({
      terms,
      settings,
      options: {
        tokenKind: "taxed",
        agentGate: true,
        buyTaxBps: 300,
        sellTaxBps: 500,
        taxDays: 365,
        burnShareBps: 1_000,
        dividendShareBps: 4_000,
        liquidityShareBps: 2_000,
        dividendMinimum: 20_000,
        dividendToken: "cake",
        taxRecipient: account(owner),
        antiFarmerHours: 24,
        commissionReceiver: account(tax.commissionReceiver),
        agentGateCollection: account(gateCollectionAddress),
      },
    });
  });

  it("writes no recipient, dividends in the pair and no gate when the settings leave them out", () => {
    const bare = {
      ...settings,
      tax: { ...tax, taxRecipient: zeroAddress, burnShareBps: 6_000, liquidityShareBps: 0 },
      dividendToken: "pair",
      gate: undefined,
    };
    const args = newTokenArgsFor(terms, bare, tokens);
    expect(args).toMatchObject({ beneficiary: zeroAddress, mktBps: 0, dividendToken: zeroAddress });
    expect(createOfArgs(args, context)?.settings).toStrictEqual(bare);
    const usdt = getAddress("0x55d398326f99059ff775485246999027b3197955");
    const none = { ...bare, tax: { ...bare.tax, dividendShareBps: 0 }, dividendMinimum: 0 };
    expect(newTokenArgsFor({ ...terms, quoteToken: usdt }, none, tokens).dividendToken).toBe(usdt);
  });

  it("writes and reads a recipient with the whole tax burned, as decision 0271's launches name it", () => {
    const burned = { burnShareBps: 10_000, dividendShareBps: 0, liquidityShareBps: 0 };
    const old = { ...settings, tax: { ...tax, ...burned }, dividendMinimum: 0, gate: undefined };
    const args = newTokenArgsFor(terms, { ...old, dividendToken: "pair" }, tokens);
    expect(args).toMatchObject({ beneficiary: owner, mktBps: 0, deflationBps: 10_000 });
    expect(createOfArgs(args, context)?.options).toMatchObject({
      ...burned,
      taxRecipient: account(owner),
    });
  });

  it("reads a changed setting back as the setting the bytes write, for the host to hold to the card", () => {
    const changed = { ...newTokenArgsFor(terms, settings, tokens), commissionReceiver: owner };
    expect(createOfArgs(changed, context)?.options["commissionReceiver"]).toBe(account(owner));
  });

  it.each([
    ["no recipient with some tax left for it", { beneficiary: zeroAddress }],
    ["shares over the whole tax", { mktBps: 4_000 }],
    ["dividends with a minimum below 10,000 tokens", { minimumShareBalance: 10n ** 18n }],
    ["a minimum that is not whole tokens", { minimumShareBalance: 20_000n * 10n ** 18n + 1n }],
    ["dividends in a token the chain does not name", { dividendToken: owner }],
    [
      "dividends in the token itself",
      { dividendToken: selfDividend, dividendBps: 0, mktBps: 7_000 },
    ],
    ["a tax that ends part way through a day", { taxDuration: 31_536_001n }],
    ["an anti-farmer wait that ends part way through an hour", { antiFarmerDuration: 86_401n }],
    ["an anti-farmer wait as long as the tax", { antiFarmerDuration: 31_536_000n }],
    ["a standard token", { tokenVersion: 2 }],
    ["another extension", { extensionID: otherExtension }],
    ["the gate's data left out", { extensionData: noBytes }],
    ["permit data", { permitData: permit }],
    ["another migration threshold", { dexThresh: 0 }],
    ["another migrator", { migratorType: 0 }],
    ["another DEX", { dexId: 1 }],
    ["another pool fee tier", { lpFeeTier: 1 }],
    ["a tax below 1%", { buyTaxRate: 50 }],
    ["a tax above 10%", { sellTaxRate: 1_001 }],
    ["no tax on either side", { buyTaxRate: 0, sellTaxRate: 0 }],
    ["a tax of no days", { taxDuration: 0n, antiFarmerDuration: 0n }],
  ])("is none the venue builds with %s", (_name, change) => {
    expect(createOfArgs({ ...newTokenArgsFor(terms, settings, tokens), ...change }, context)).toBe(
      undefined,
    );
  });
});

describe("a plain Flap create call", () => {
  const plain: FlapLaunchSettings = {
    kind: "plain",
    tax: undefined,
    dividendMinimum: 10_000,
    dividendToken: "pair",
    gate: undefined,
  };

  it("writes one dividend slot in the pair, migrates to PancakeSwap Infinity, and reads back", () => {
    const args = newPlainTokenArgsFor(terms, plain);
    expect(args).toMatchObject({
      tokenVersion: 7,
      migratorType: 3,
      buyTaxRate: 0,
      sellTaxRate: 0,
      taxDuration: 0n,
      commissionReceiver: zeroAddress,
    });
    expect(args.feeConfigs[0]).toStrictEqual({
      feeType: 2,
      bps: 10_000,
      marketingAddress: zeroAddress,
      dividendToken: zeroAddress,
      minimumShareBalance: 10_000n * 10n ** 18n,
    });
    expect(newPlainTokenArgsOf(newPlainTokenCallData(args))).toStrictEqual(args);
    expect(plainOfArgs(args, context)).toStrictEqual({
      terms,
      settings: plain,
      options: {
        tokenKind: "plain",
        agentGate: false,
        burnShareBps: 0,
        dividendShareBps: 0,
        liquidityShareBps: 0,
        dividendMinimum: 10_000,
      },
    });
    const gated = newPlainTokenArgsFor(terms, { ...plain, gate: gateCollectionAddress });
    expect(plainOfArgs(gated, context)?.settings.gate).toBe(gateCollectionAddress);
  });

  const args = newPlainTokenArgsFor(terms, plain);
  const [slot, ...rest] = args.feeConfigs;
  it.each([
    ["a tax", { buyTaxRate: 300, taxDuration: 86_400n }],
    ["an anti-farmer wait", { antiFarmerDuration: 3_600n }],
    ["a commission", { commissionReceiver: owner }],
    ["another migrator", { migratorType: 1 }],
    ["a tax token's version", { tokenVersion: 6 }],
    ["dividends in another token", { feeConfigs: [{ ...slot, dividendToken: owner }, ...rest] }],
    [
      "a marketing slot",
      { feeConfigs: [{ ...slot, feeType: 1, marketingAddress: owner }, ...rest] },
    ],
    [
      "a minimum below 10,000 tokens",
      { feeConfigs: [{ ...slot, minimumShareBalance: 1n }, ...rest] },
    ],
    ["a second slot", { feeConfigs: [slot, { ...slot, bps: 1 }, rest[1], rest[2]] }],
  ])("is none the venue builds with %s", (_name, change) => {
    expect(plainOfArgs({ ...args, ...change } as typeof args, context)).toBeUndefined();
  });
});
