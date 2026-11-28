import {
  accountRefSchema,
  assetRefSchema,
  chainRefSchema,
  createChainRegistry,
} from "@binference/chain";
import {
  createFakeChainDefinition,
  createFakeFamily,
  createFakeSigningScheme,
} from "@binference/chain/testing";
import { createSecret, idSchema, ok } from "@binference/core";
import { createManualClock } from "@binference/core/testing";
import {
  ceilingEditorContract,
  createFakeCeilingEditor,
  fakeOwnerKeyCode,
} from "@binference/engine/testing";
import { describe, expect, it } from "vitest";
import { createCustodyCell } from "./custody-cell.js";
import type { OpenedCustody } from "./open-custody.js";

const uuid = "0190f1c2-3a4b-7c5d-8e6f-000000000001";
const wallet = idSchema("wal").parse(`wal_${uuid}`);
const chain = chainRefSchema.parse("eip155:56");
const account = accountRefSchema.parse("eip155:56:0x8894E0a0c962CB723c1976a4421c95949bE2D4E3");
const live = (): { readonly signal: AbortSignal } => ({ signal: new AbortController().signal });
const signed = { chain, raw: "0x02" };
const made = { account };
const sealedKey = { ciphertext: "c2VhbGVk", encapsulatedKey: "ZW5j" };

function opened(): OpenedCustody {
  return {
    signer: {
      account: async () => Promise.resolve(ok(account)),
      signTransaction: async () => Promise.resolve(ok(signed)),
      signLaunchpadSignIn: async () => Promise.resolve(ok("0xsigned")),
    },
    ceilings: {
      setRecipients: async () => Promise.resolve(ok(undefined)),
      signRecipients: async () => Promise.resolve(ok([])),
      sendSigned: async () => Promise.resolve(ok(undefined)),
    },
    walletMaker: { make: async () => Promise.resolve(ok(made)) },
    exporter: { exportSealed: async () => Promise.resolve(ok(sealedKey)) },
    stopped: new Promise(() => undefined),
    stop: async () => Promise.resolve(),
  } as never;
}

const fakeAccounts = [
  accountRefSchema.parse("fake:1:0x000000a1"),
  accountRefSchema.parse("fake:1:0x000000a2"),
  accountRefSchema.parse("fake:1:0x000000a3"),
] as const;

// A cell holding custody whose ceilings are the engine's fake editor, on the fake chain.
// The one 24-hour cap the subject's ceiling names: 10 coins, $1,000 at the floor.
const dayCap = {
  asset: assetRefSchema.parse("fake:1/slip44:1"),
  limit: 10n * 10n ** 18n,
  windowSeconds: 86_400,
  floorUsdMicros: 1_000_000_000n,
};

async function editorSubject() {
  const clock = createManualClock(1_800_000_000_000);
  const chains = createChainRegistry({
    chains: [createFakeChainDefinition()],
    families: [createFakeFamily()],
    signingSchemes: [createFakeSigningScheme()],
  });
  const editor = createFakeCeilingEditor({ clock, chains });
  const calls = { contracts: [], perTxNativeBase: 10n ** 18n, dayCaps: [dayCap] };
  editor.put("ceiling-1", [fakeAccounts[0], fakeAccounts[1]], calls);
  const cell = createCustodyCell(() => undefined);
  cell.hold({ ...opened(), ceilings: editor });
  return Promise.resolve({
    editor: cell.ceilings,
    ownerKey: createSecret(fakeOwnerKeyCode),
    otherKey: createSecret("bnok1aaaaa bbbbb ccccc ddddd eeeee"),
    ceiling: "ceiling-1",
    unknownCeiling: "ceiling-9",
    accounts: fakeAccounts,
    elsewhere: accountRefSchema.parse("fake:2:0x000000e1"),
    venues: { known: "fake-swap", unknown: "no-such-venue" },
    recipients: async () => Promise.resolve(editor.recipients("ceiling-1") ?? []),
    now: () => clock.now(),
  });
}

describe("the custody cell", () => {
  it.each(ceilingEditorContract({ create: editorSubject }))(
    "follows the ceiling editor contract through the custody it holds: $name",
    async ({ run }) => {
      await expect(run()).resolves.toBeUndefined();
    },
  );

  it("signs nothing and knows no wallet while the engine is locked", async () => {
    const cell = createCustodyCell(() => undefined);
    expect(cell.isOpen()).toBe(false);
    await expect(cell.signer.account(wallet, chain, live())).resolves.toStrictEqual({
      ok: false,
      error: "unknown_wallet",
    });
    await expect(cell.signer.signTransaction({} as never, live())).resolves.toStrictEqual({
      ok: false,
      error: "refused",
    });
    await expect(cell.signer.signLaunchpadSignIn({} as never, live())).resolves.toStrictEqual({
      ok: false,
      error: "refused",
    });
    await expect(cell.ceilings.sendSigned({} as never, live())).rejects.toMatchObject({
      code: "wallet.custody_down",
    });
    await expect(cell.ceilings.setRecipients({} as never, live())).rejects.toMatchObject({
      code: "wallet.custody_down",
    });
    await expect(cell.ceilings.signRecipients({} as never, live())).rejects.toMatchObject({
      code: "wallet.custody_down",
    });
    await expect(cell.walletMaker.make({} as never, live())).rejects.toMatchObject({
      code: "wallet.custody_down",
    });
    await expect(cell.ceilings.read("ceiling", live())).rejects.toMatchObject({
      code: "wallet.custody_down",
    });
    await expect(cell.exporter.exportSealed({} as never, live())).rejects.toMatchObject({
      code: "wallet.custody_down",
    });
  });

  it("signs through the custody it holds, until that is released", async () => {
    const cell = createCustodyCell(() => undefined);
    const custody = opened();
    cell.hold(custody);
    expect([cell.isOpen(), cell.holds(custody)]).toStrictEqual([true, true]);
    await expect(cell.signer.account(wallet, chain, live())).resolves.toStrictEqual(ok(account));
    await expect(cell.signer.signTransaction({} as never, live())).resolves.toStrictEqual(
      ok(signed),
    );
    await expect(cell.signer.signLaunchpadSignIn({} as never, live())).resolves.toStrictEqual(
      ok("0xsigned"),
    );
    await expect(cell.ceilings.sendSigned({} as never, live())).resolves.toStrictEqual(
      ok(undefined),
    );
    await expect(cell.walletMaker.make({} as never, live())).resolves.toStrictEqual(ok(made));
    await expect(cell.exporter.exportSealed({} as never, live())).resolves.toStrictEqual(
      ok(sealedKey),
    );
    expect(cell.release()).toBe(custody);
    expect([cell.isOpen(), cell.holds(custody), cell.release()]).toStrictEqual([
      false,
      false,
      undefined,
    ]);
  });

  it("answers nothing on an aborted signal", async () => {
    const stopped = { signal: AbortSignal.abort(new Error("stopped")) };
    const cell = createCustodyCell(() => undefined);
    await expect(cell.signer.account(wallet, chain, stopped)).rejects.toThrow("stopped");
    await expect(cell.signer.signTransaction({} as never, stopped)).rejects.toThrow("stopped");
    await expect(cell.ceilings.sendSigned({} as never, stopped)).rejects.toThrow("stopped");
  });
});
