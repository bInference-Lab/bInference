import type { Id } from "@binference/core";
import { describe, expect, it } from "vitest";
import { accountRefSchema } from "../caip/account-ref.js";
import { assetRefSchema } from "../caip/asset-ref.js";
import { chainRefSchema } from "../caip/chain-ref.js";
import {
  type SignInSubject,
  signerContract,
  type SignerSubject,
} from "../contracts/signer-contract.js";
import type { SignRequest } from "../sign-request.js";
import type { ChainSignIn } from "../signing/sign-in-template.js";
import type { UnsignedTx } from "../transaction.js";
import { createFakeSigner, type FakeSigner } from "./fake-signer.js";
import { createFakeSigningScheme, signInFake } from "./fake-signing-scheme.js";

const wallet = "wal_0190f1c2-3b4c-7d5e-8f60-718293a4b5c6" as Id<"wal">;
const unknownWallet = "wal_0190f1c2-3b4c-7d5e-8f60-718293a4b5c7" as Id<"wal">;
const account = accountRefSchema.parse("fake:1:0x0000000a");
const tx: UnsignedTx = { chain: chainRefSchema.parse("fake:1"), from: account, payload: "send|1" };
const intent = "int_0190f1c2-3b4c-7d5e-8f60-718293a4b5c6" as Id<"int">;
const request: SignRequest = {
  wallet,
  intent,
  step: { index: 0, chain: tx.chain, action: { kind: "call", nativeValue: 0n } },
  authorization: {
    kind: "approvalMode",
    grant: {
      approvalMode: "auto",
      agent: "agt_0190f1c2-3b4c-7d5e-8f60-718293a4b5c6" as Id<"agt">,
      intent,
      kind: "swap",
      modeVersion: 3,
      termsHash: "0".repeat(64),
      grantedAtMs: 0,
      expiresAtMs: 60_000,
      networkFeeCapNativeBase: 1n,
    },
    current: {
      agent: "agt_0190f1c2-3b4c-7d5e-8f60-718293a4b5c6" as Id<"agt">,
      mode: "auto",
      version: 3,
    },
  },
  termsHash: "0".repeat(64),
  allowed: { contracts: [], spenders: [], recipients: [] },
  tx,
};
const live = { signal: new AbortController().signal };

function subjectOf(signer: FakeSigner): SignerSubject {
  return {
    signer,
    scheme: createFakeSigningScheme(),
    wallet,
    account,
    otherChain: chainRefSchema.parse("fake:2"),
    unknownWallet,
    tx,
    foreignTx: { ...tx, from: accountRefSchema.parse("fake:1:0x0000000b") },
  };
}

const launchWallet = "wal_0190f1c2-3b4c-7d5e-8f60-718293a4b5c9" as Id<"wal">;
const launchAccount = accountRefSchema.parse("fake:1:0x0000000c");
const template: ChainSignIn = {
  chain: tx.chain,
  venue: "pad",
  prefix: "Sign in to pad ",
  nonceCharacters: "0123456789",
  nonceMostBytes: 6,
};

const fakeOf = (): FakeSigner =>
  createFakeSigner(
    new Map([
      [wallet, account],
      [launchWallet, launchAccount],
    ]),
    { launchWallets: new Set([launchWallet]), signIns: [template] },
  );

const signIn: SignInSubject = {
  request: {
    wallet: launchWallet,
    intent,
    launchpad: "pad",
    chain: tx.chain,
    message: "Sign in to pad 123456",
  },
  verifies: async (signature) =>
    Promise.resolve(signature === signInFake("Sign in to pad 123456", "0x0000000c")),
  otherMessages: [
    "Sign in to pad 1234567",
    "Sign in to pad ",
    "Sign in to pad 12a",
    "sign in to pad 1",
  ],
};

describe("fake signer", () => {
  it.each(
    signerContract({
      create: () => subjectOf(fakeOf()),
      service: () => {
        const signer = fakeOf();
        return { ...subjectOf(signer), controls: signer };
      },
      signIn: () => ({ ...subjectOf(fakeOf()), signIn }),
    }),
  )("follows the contract: $name", async ({ run }) => {
    await expect(run()).resolves.toBeUndefined();
  });

  it("refuses a wallet once its owner removed the signer, and only that wallet", async () => {
    const other = "wal_0190f1c2-3b4c-7d5e-8f60-718293a4b5c8" as Id<"wal">;
    const signer = createFakeSigner(
      new Map([
        [wallet, account],
        [other, account],
      ]),
    );
    signer.removeFrom(wallet);
    await expect(signer.signTransaction(request, live)).resolves.toStrictEqual({
      ok: false,
      error: "refused",
    });
    await expect(
      signer.signTransaction({ ...request, wallet: other }, live),
    ).resolves.toMatchObject({ ok: true });
  });

  it("refuses a sign-in once its owner removed the signer from the launch wallet", async () => {
    const signer = fakeOf();
    signer.removeFrom(launchWallet);
    await expect(signer.signLaunchpadSignIn(signIn.request, live)).resolves.toStrictEqual({
      ok: false,
      error: "refused",
    });
  });

  it("refuses a sign-in for a launchpad or on a chain it holds no template for", async () => {
    const signer = fakeOf();
    const answers = await Promise.all([
      signer.signLaunchpadSignIn({ ...signIn.request, launchpad: "other" }, live),
      signer.signLaunchpadSignIn(
        { ...signIn.request, chain: chainRefSchema.parse("fake:2") },
        live,
      ),
    ]);
    expect(answers).toStrictEqual([
      { ok: false, error: "refused" },
      { ok: false, error: "unknown_wallet" },
    ]);
  });

  it("signs again once its sums and its lock are cleared", async () => {
    const signer = fakeOf();
    signer.lock("key_check");
    signer.fillSums({
      chain: tx.chain,
      asset: assetRefSchema.parse("fake:1/slip44:1"),
      capBase: 1n,
      usedBase: 1n,
      askedBase: 1n,
      roomAtMs: 0,
    });
    await expect(signer.signTransaction(request, live)).resolves.toMatchObject({
      error: "locked",
    });
    signer.lock(undefined);
    await expect(signer.signTransaction(request, live)).resolves.toMatchObject({
      error: "over_sums",
    });
    signer.fillSums(undefined);
    await expect(signer.signTransaction(request, live)).resolves.toMatchObject({ ok: true });
  });
});
