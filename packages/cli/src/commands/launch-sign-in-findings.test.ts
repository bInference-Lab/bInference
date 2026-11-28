import { accountRefSchema, chainRefSchema } from "@binference/chain";
import type { CeilingView, WalletView } from "@binference/protocol";
import { describe, expect, it } from "vitest";
import type { EngineReader } from "./engine-reach.js";
import {
  type LaunchCeiling,
  launchCeilingsOf,
  launchSignInsOf,
} from "./launch-sign-in-findings.js";

const bsc = chainRefSchema.parse("eip155:56");
const fourmeme = { chain: bsc, venue: "fourmeme", prefix: "You are sign in Meme ", mostBytes: 27n };

// A launch wallet as `wallet/list` shows it, and its ceiling holding the sign-ins given.
function launchCeiling(n: number, signIns: CeilingView["signIns"]): LaunchCeiling {
  const wallet = {
    wallet: `wal_0190f1c2-3a4b-7c5d-8e6f-00000000000${String(n)}`,
    agent: "agt_0190f1c2-3a4b-7c5d-8e6f-000000000001",
    address: accountRefSchema.parse(`eip155:56:0x${String(n).repeat(40)}`),
    label: `wallet ${String(n)}`,
    createdAt: n,
    role: "launch",
  } as unknown as WalletView;
  const ceiling = {
    wallet: wallet.wallet,
    chains: [bsc],
    venues: ["kyberswap"],
    perTxNative: 10n ** 18n,
    recipients: [],
    readAt: n,
    ...(signIns === undefined ? {} : { signIns }),
  } as CeilingView;
  return { wallet, ceiling };
}

describe("the check of launch wallets' sign-ins", () => {
  it("warns with each launch wallet whose ceiling lacks a launchpad's sign-in or holds a looser one", () => {
    const older = launchCeiling(1, undefined);
    const looser = launchCeiling(2, [{ ...fourmeme, mostBytes: 99n }]);
    const finding = launchSignInsOf([older, looser, launchCeiling(3, [fourmeme])]);
    expect(finding).toMatchObject({
      check: "wallets.launch_sign_ins",
      level: "warn",
      message: {
        key: "check.launchSignIns",
        values: {
          count: 2,
          wallets: `${older.wallet.wallet} (${older.wallet.address}): fourmeme; ${looser.wallet.wallet} (${looser.wallet.address}): fourmeme`,
        },
      },
      details: {
        wallets: [older.wallet.wallet, looser.wallet.wallet],
        venues: [["fourmeme"], ["fourmeme"]],
      },
    });
  });

  it("is fine when every ceiling holds its sign-ins, and skipped without the ceilings to read", () => {
    expect(launchSignInsOf([launchCeiling(1, [fourmeme])]).level).toBe("ok");
    expect(launchSignInsOf([]).level).toBe("ok");
    expect(launchSignInsOf(undefined).level).toBe("skip");
  });
});

// An engine that answers each wallet's ceiling, or fails every read when told to.
function engineAnswering(answer: "ceiling" | "failure") {
  const asked: unknown[] = [];
  const client = {
    call: async (op: string, args: { readonly wallet: string }) => {
      asked.push([op, args.wallet]);
      return answer === "ceiling"
        ? Promise.resolve(launchCeiling(1, [fourmeme]).ceiling)
        : Promise.reject(new Error("custody is locked"));
    },
    close: () => {},
  } as unknown as EngineReader;
  return { client, asked };
}

describe("the launch wallets' ceilings the check reads", () => {
  const signal = new AbortController().signal;
  it("reads only each agent's live launch wallet, and none when a read fails", async () => {
    const { wallet } = launchCeiling(1, []);
    const wallets = [
      wallet,
      { ...wallet, wallet: "wal_main", role: undefined },
      { ...wallet, wallet: "wal_extra", extra: true },
      { ...wallet, wallet: "wal_archived", archivedAt: 1 },
    ] as WalletView[];
    const answered = engineAnswering("ceiling");
    const read = await launchCeilingsOf(answered.client, wallets, signal);
    expect([read?.map((item) => item.wallet.wallet), answered.asked]).toStrictEqual([
      [wallet.wallet],
      [["ceiling/get", wallet.wallet]],
    ]);
    const failing = engineAnswering("failure");
    await expect(launchCeilingsOf(failing.client, wallets, signal)).resolves.toBeUndefined();
    await expect(launchCeilingsOf(failing.client, undefined, signal)).resolves.toBeUndefined();
  });
});
