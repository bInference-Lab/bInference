import { accountRefSchema, type LaunchTerms, type TxSimulator } from "@binference/plugin-sdk";
import { encodeFunctionData, getAddress, parseAbi, parseEther } from "viem";
import { describe, expect, it } from "vitest";
import {
  cake,
  dryRunSimulator,
  launchPartsOver,
  recordedFirstBuyOut,
  testLaunch,
  usdc,
} from "../testing/launch-fixtures.js";
import { bnb, bscChain, scriptedPortal, usd1, usdt } from "../testing/portal-fixtures.js";
import {
  gateCollectionAddress,
  gateHolderAddress,
  recordedLaunchAnswers,
  recordedLockFee,
} from "../testing/recorded-launch-reads.js";
import { quoteLaunch } from "./quote-launch.js";

const { signal } = new AbortController();
const withOptions = (options: Record<string, number | string | boolean>): LaunchTerms => ({
  ...testLaunch,
  options: { ...testLaunch.options, ...options },
});
const dividends = { dividendShareBps: 5_000, dividendMinimum: 10_000 };
// A simulator under which every step reverts.
const revertingSimulator: Pick<TxSimulator, "simulate"> = {
  simulate: async (drafts) =>
    Promise.resolve(
      drafts.map(() => ({ status: "reverted", gasUsed: 1n, transfers: [], approvals: [] })),
    ),
};

describe("a Flap launch's quote", () => {
  it("runs its create call dry and reads the first buy, with no launch fee", async () => {
    const simulator = dryRunSimulator();
    const parts = launchPartsOver(undefined, simulator);
    await expect(quoteLaunch(testLaunch, parts, signal)).resolves.toStrictEqual({
      ok: true,
      value: { fee: { asset: bnb, base: 0n }, tokenDecimals: 18, firstBuyOut: recordedFirstBuyOut },
    });
    expect(simulator.runs()).toBe(1);
  });

  it("quotes a salt lock's fee as the launch fee, and runs the lock before the create call", async () => {
    const runs: { drafts: number; balances: unknown }[] = [];
    const dryRun = dryRunSimulator();
    const simulator: Pick<TxSimulator, "simulate"> = {
      async simulate(drafts, options) {
        runs.push({ drafts: drafts.length, balances: options.balances });
        return dryRun.simulate(drafts, options);
      },
    };
    const quote = await quoteLaunch(
      withOptions({ saltLock: true }),
      launchPartsOver(undefined, simulator),
      signal,
    );
    expect(quote).toMatchObject({
      ok: true,
      value: { fee: { asset: bnb, base: recordedLockFee } },
    });
    const held = [{ asset: bnb, base: parseEther("0.1") + recordedLockFee }];
    expect(runs).toStrictEqual([{ drafts: 2, balances: held }]);
  });

  it("works out the holder gate's collection, the registry's, which the Portal lets gate a launch", async () => {
    const { firstBuy: _firstBuy, ...terms } = withOptions({ agentGate: true });
    const quote = await quoteLaunch(terms, launchPartsOver(), signal);
    expect(quote).toMatchObject({
      ok: true,
      value: { settings: { agentGateCollection: gateCollectionAddress } },
    });
  });

  it("names the most a gated first buy spends when the Portal pays the rest back", async () => {
    // As the Portal did on 2026-11-30 for a gated 0.2 BNB first buy: it kept 0.11767 BNB.
    const refund = 82_325_352_448_923_762n;
    const holder = accountRefSchema.parse(`${bscChain}:${gateHolderAddress}`);
    const terms = { ...withOptions({ agentGate: true }), wallet: holder };
    const firstBuy = { asset: bnb, base: parseEther("0.2") };
    const capped = launchPartsOver(undefined, dryRunSimulator(recordedFirstBuyOut, refund));
    await expect(quoteLaunch({ ...terms, firstBuy }, capped, signal)).resolves.toMatchObject({
      ok: true,
      value: { firstBuyMost: parseEther("0.2") - refund },
    });
    const whole = await quoteLaunch({ ...terms, firstBuy }, launchPartsOver(), signal);
    expect(whole).toMatchObject({ ok: true });
    expect(whole).not.toHaveProperty("value.firstBuyMost");
  });

  it("takes a gated first buy only from a launch wallet that holds the collection", async () => {
    const gated = withOptions({ agentGate: true });
    await expect(quoteLaunch(gated, launchPartsOver(), signal)).resolves.toStrictEqual({
      ok: false,
      error: "gate_not_held",
    });
    const holder = accountRefSchema.parse(`${bscChain}:${gateHolderAddress}`);
    await expect(
      quoteLaunch({ ...gated, wallet: holder }, launchPartsOver(), signal),
    ).resolves.toMatchObject({ ok: true });
  });

  it("refuses a gate once the Portal no longer lets the registry's collection gate a launch", async () => {
    const abi = parseAbi(["function nftWhitelisted(address nft) view returns (bool)"]);
    const data = encodeFunctionData({
      abi,
      functionName: "nftWhitelisted",
      args: [gateCollectionAddress],
    });
    const answers = new Map([
      ...recordedLaunchAnswers,
      [data, { result: `0x${"00".repeat(32)}` as const }],
    ]);
    const parts = launchPartsOver(undefined, undefined, scriptedPortal(answers));
    await expect(
      quoteLaunch(withOptions({ agentGate: true }), parts, signal),
    ).resolves.toStrictEqual({
      ok: false,
      error: "gate_unavailable",
    });
  });

  it.each([
    { name: "Cake against BNB", pair: bnb, word: "cake", answer: { ok: true } },
    { name: "Cake against USDT", pair: usdt, word: "cake", answer: { ok: true } },
    { name: "the token itself", pair: bnb, word: "self", answer: { ok: true } },
    {
      name: "USD1 against USDT, which Flap cannot swap into",
      pair: usdt,
      word: "usd1",
      answer: { ok: false, error: "dividend_token_refused" },
    },
  ])("holds dividends in $name to Flap's SwapRegistry", async (row) => {
    const firstBuy = { asset: row.pair, base: parseEther("0.1") };
    const options = withOptions({ ...dividends, dividendToken: row.word });
    const quote = await quoteLaunch(
      { ...options, pair: row.pair, firstBuy },
      launchPartsOver(),
      signal,
    );
    expect(quote).toMatchObject(row.answer);
  });

  it.each([
    { name: "USDC, which the curves trade against", pair: usdc, answer: { ok: true } },
    {
      name: "Cake, which the curves do not trade against",
      pair: cake,
      answer: { ok: false, error: "pair_refused" },
    },
    { name: "USD1, which the curves trade against", pair: usd1, answer: { ok: true } },
  ])("launches against $name as the Portal takes it", async (row) => {
    const terms = { ...testLaunch, pair: row.pair, firstBuy: { asset: row.pair, base: 1n } };
    await expect(quoteLaunch(terms, launchPartsOver(), signal)).resolves.toMatchObject(row.answer);
  });

  it("refuses a pair the curves trade against once the Portal stops launches against it", async () => {
    const abi = parseAbi(["function quoteTokenCreationDisabled(address) view returns (bool)"]);
    const data = encodeFunctionData({
      abi,
      functionName: "quoteTokenCreationDisabled",
      args: [getAddress("0x55d398326f99059fF775485246999027B3197955")],
    });
    const stopped = new Map([
      ...recordedLaunchAnswers,
      [data, { result: `0x${"00".repeat(31)}01` as const }],
    ]);
    const parts = launchPartsOver(undefined, undefined, scriptedPortal(stopped));
    const terms = { ...testLaunch, pair: usdt, firstBuy: { asset: usdt, base: 1n } };
    await expect(quoteLaunch(terms, parts, signal)).resolves.toStrictEqual({
      ok: false,
      error: "pair_refused",
    });
  });

  it.each([
    { name: "reverts", simulator: revertingSimulator },
    { name: "buys none of the token", simulator: dryRunSimulator(0n) },
  ])("answers a dry run that $name as failed", async ({ simulator }) => {
    await expect(
      quoteLaunch(testLaunch, launchPartsOver(undefined, simulator), signal),
    ).resolves.toStrictEqual({ ok: false, error: "dry_run_failed" });
  });

  it("refuses taxes Flap does not take before any read or dry run", async () => {
    const simulator = dryRunSimulator();
    const parts = launchPartsOver(undefined, simulator);
    await expect(quoteLaunch(withOptions({ buyTaxBps: 50 }), parts, signal)).rejects.toMatchObject({
      code: "flap.bad_settings",
    });
    expect(simulator.runs()).toBe(0);
  });

  it("answers a pair of another chain as no route", async () => {
    const other = { ...testLaunch, pair: usdc.replace("eip155:56", "eip155:1") as typeof usdc };
    await expect(quoteLaunch(other, launchPartsOver(), signal)).resolves.toStrictEqual({
      ok: false,
      error: "no_route",
    });
  });
});
