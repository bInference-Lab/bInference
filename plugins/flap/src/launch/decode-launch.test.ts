import { accountRefSchema, assetRefSchema, type LaunchTerms } from "@binference/plugin-sdk";
import { decodeEvmDraft, encodeEvmDraft } from "@binference/plugin-sdk/evm";
import { draftAt, successOf } from "@binference/plugin-sdk/testing";
import { type Hex, parseEther } from "viem";
import { describe, expect, it } from "vitest";
import { newTokenArgsOf, newTokenCallData } from "../portal/launch-call.js";
import { lockSaltCallData } from "../portal/lock-call.js";
import { newPlainTokenArgsOf, newPlainTokenCallData } from "../portal/plain-launch-call.js";
import { recordedCid } from "../testing/flap-api-fake.js";
import { launchPartsOver, testLaunch, testOwner } from "../testing/launch-fixtures.js";
import { bnb, bscChain, recordedWallet, usdt } from "../testing/portal-fixtures.js";
import { gateCollectionAddress, recordedLockFee } from "../testing/recorded-launch-reads.js";
import { decodeLaunch, decodeLaunchLock } from "./decode-launch.js";
import { flapSettingsOf } from "./launch-settings.js";
import { launchStepsOf, placeOf } from "./launch-steps.js";

// A tax token's salt a BSC launch used, and a plain token's.
const taxedSalt: Hex = "0xfa46d944e827c386aa1f9207cbd6e50a331ca1d51228261ac83939d2a0119f0a";
const plainSalt: Hex = "0xbb3842a3e23d2ab6498a59f9621377f17f3b69e864a583e35ce647841d4db95f";

const plainLaunch: LaunchTerms = {
  ...testLaunch,
  options: {
    tokenKind: "plain",
    dividendMinimum: 10_000,
    burnShareBps: 0,
    dividendShareBps: 0,
    liquidityShareBps: 0,
    saltLock: false,
    agentGate: false,
  },
};

// A launch's settings as its create call writes them: all but the lock, which the host reads from
// the plan.
const createdOf = (options: LaunchTerms["options"]): LaunchTerms["options"] =>
  Object.fromEntries(Object.entries(options).filter(([name]) => name !== "saltLock"));

// The steps of a launch with the recorded metadata, its kind's recorded salt and the lock's fee.
function stepsOf(terms: LaunchTerms, lockFee?: bigint) {
  const parts = launchPartsOver();
  const placed = placeOf(terms, parts);
  if (placed === undefined) {
    throw new Error("Flap does not launch this here.");
  }
  const settings = flapSettingsOf(terms.options);
  const salt = settings.kind === "taxed" ? taxedSalt : plainSalt;
  const written = { meta: recordedCid, salt, settings, lockFee };
  return { parts, built: launchStepsOf(terms, placed, written) };
}

const portal = accountRefSchema.parse(`${bscChain}:0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0`);
const redraft = (data: Hex, value: bigint) =>
  encodeEvmDraft({ from: recordedWallet, to: portal, value, data });

describe("a Flap create call's decoding", () => {
  it("reads the token, the first buy for the caller with no minimum, and every setting", () => {
    const { parts, built } = stepsOf(testLaunch);
    const call = draftAt(built.steps, 0);
    expect(successOf(decodeEvmDraft(call)).value).toBe(parseEther("0.1"));
    expect(successOf(decodeLaunch(call, parts))).toStrictEqual({
      token: assetRefSchema.parse(`${bscChain}/erc20:0x01D47b3fDF1E9CaA63c69c6F0B08449a89417777`),
      name: "Moon Cat",
      symbol: "MCAT",
      metadataUri: recordedCid,
      pair: bnb,
      feeBase: 0n,
      firstBuy: { spend: testLaunch.firstBuy, minOut: 0n, recipient: recordedWallet },
      options: { ...createdOf(testLaunch.options), taxRecipient: testOwner },
    });
  });

  it("reads a plain token at its 8888 address, with its dividend minimum", () => {
    const { parts, built } = stepsOf(plainLaunch);
    expect(successOf(decodeLaunch(draftAt(built.steps, 0), parts))).toMatchObject({
      token: assetRefSchema.parse(`${bscChain}/erc20:0x37daA2BE859Eee19951c453FfF434c115F748888`),
      options: createdOf(plainLaunch.options),
    });
  });

  it("approves the Portal for exactly a USDT first buy before the create call", () => {
    const terms = { ...testLaunch, pair: usdt, firstBuy: { asset: usdt, base: 7n } };
    const { parts, built } = stepsOf(terms);
    expect(built.steps).toHaveLength(2);
    expect(successOf(decodeLaunch(draftAt(built.steps, 1), parts)).firstBuy).toStrictEqual({
      spend: { asset: usdt, base: 7n },
      minOut: 0n,
      recipient: recordedWallet,
    });
  });

  it("reads a gated launch's collection", () => {
    const gated = {
      ...testLaunch.options,
      agentGate: true,
      agentGateCollection: `${bscChain}:${gateCollectionAddress}`,
    };
    const { parts, built } = stepsOf({ ...testLaunch, options: gated });
    expect(successOf(decodeLaunch(draftAt(built.steps, 0), parts)).options).toStrictEqual({
      ...createdOf(gated),
      taxRecipient: testOwner,
    });
  });

  it("refuses a call that is no create call, and one that pays less than its coin first buy", () => {
    const { parts, built } = stepsOf(testLaunch);
    const call = successOf(decodeEvmDraft(draftAt(built.steps, 0)));
    expect(decodeLaunch(redraft(call.data, 1n), parts)).toStrictEqual({
      ok: false,
      error: "unknown_call",
    });
    expect(decodeLaunch(redraft("0x12345678", 0n), parts)).toStrictEqual({
      ok: false,
      error: "unknown_call",
    });
  });

  it.each([
    ["a salt whose token does not end in 7777", { salt: `0x${"22".repeat(32)}` as const }],
    ["a plain token's salt", { salt: plainSalt }],
  ])("refuses a taxed call with %s", (_name, change) => {
    const { parts, built } = stepsOf(testLaunch);
    const call = successOf(decodeEvmDraft(draftAt(built.steps, 0)));
    const args = newTokenArgsOf(call.data);
    const changed = { ...args, ...change } as NonNullable<typeof args>;
    expect(decodeLaunch(redraft(newTokenCallData(changed), call.value), parts)).toStrictEqual({
      ok: false,
      error: "unknown_call",
    });
  });

  it("refuses a plain call with a tax token's salt", () => {
    const { parts, built } = stepsOf(plainLaunch);
    const call = successOf(decodeEvmDraft(draftAt(built.steps, 0)));
    const args = newPlainTokenArgsOf(call.data);
    const changed = { ...args, salt: taxedSalt } as NonNullable<typeof args>;
    expect(decodeLaunch(redraft(newPlainTokenCallData(changed), call.value), parts)).toStrictEqual({
      ok: false,
      error: "unknown_call",
    });
  });

  it("refuses a call with bytes after its arguments", () => {
    const { parts, built } = stepsOf(testLaunch);
    const call = successOf(decodeEvmDraft(draftAt(built.steps, 0)));
    expect(decodeLaunch(redraft(`${call.data}00`, call.value), parts)).toStrictEqual({
      ok: false,
      error: "unknown_call",
    });
  });
});

describe("a Flap salt lock's decoding", () => {
  it("locks the salt before the create call, for the token's kind, paying the lock's fee", () => {
    const locked = { ...testLaunch, options: { ...testLaunch.options, saltLock: true } };
    const { parts, built } = stepsOf(locked, recordedLockFee);
    expect(built.steps).toHaveLength(2);
    const lock = successOf(decodeLaunchLock(draftAt(built.steps, 0), parts));
    expect(lock).toStrictEqual({
      token: assetRefSchema.parse(`${bscChain}/erc20:0x01D47b3fDF1E9CaA63c69c6F0B08449a89417777`),
      feeBase: recordedLockFee,
    });
    expect(successOf(decodeLaunch(draftAt(built.steps, 1), parts)).token).toBe(lock.token);
    expect(decodeLaunch(draftAt(built.steps, 0), parts)).toStrictEqual({
      ok: false,
      error: "unknown_call",
    });
    expect(decodeLaunchLock(draftAt(built.steps, 1), parts)).toStrictEqual({
      ok: false,
      error: "unknown_call",
    });
  });

  it.each([
    ["no fee", lockSaltCallData({ salt: taxedSalt, tokenVersion: 6 }), 0n],
    [
      "a plain token's version for a tax token's salt",
      lockSaltCallData({ salt: taxedSalt, tokenVersion: 7 }),
      recordedLockFee,
    ],
    [
      "a version no token of this venue has",
      lockSaltCallData({ salt: taxedSalt, tokenVersion: 1 }),
      recordedLockFee,
    ],
    [
      "bytes after its arguments",
      `${lockSaltCallData({ salt: taxedSalt, tokenVersion: 6 })}00` as const,
      recordedLockFee,
    ],
  ])("refuses a lock with %s", (_name, data, value) => {
    expect(decodeLaunchLock(redraft(data, value), launchPartsOver())).toStrictEqual({
      ok: false,
      error: "unknown_call",
    });
  });
});
