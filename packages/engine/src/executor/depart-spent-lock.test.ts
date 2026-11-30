import { accountRefSchema, chainRefSchema, type TxDraft } from "@binference/chain";
import { fakeDraft } from "@binference/chain/testing";
import { ok } from "@binference/core";
import { createManualClock } from "@binference/core/testing";
import { describe, expect, it } from "vitest";
import type { IntentSnapshot } from "../intents/create-stored-intents.js";
import { requestDocument } from "../intents/intent-documents.schema.js";
import type { IntentRecord } from "../intents/intent-record.js";
import { testAgent, testCoin, testNowMs } from "../intents/test-intents.js";
import { tokenLaunchQuoteDocument } from "../intents/token-launch-quote.js";
import { testLaunch, testLaunchAccount, testLaunchWallet } from "../money-path/test-launches.js";
import { testChains } from "../operations/test-engine.js";
import type { TransactionRecord } from "../wallet-queue/transaction-record.js";
import { departSpentLock } from "./depart-spent-lock.js";
import type { ExecutionRun } from "./executor-run.js";

const chain = testChains().get(chainRefSchema.parse("fake:1"));
const account = accountRefSchema.parse("fake:1:0x0000000c");
const intent = "int_0190f1c2-3a4b-7c5d-8e6f-000000000476";

const lock = fakeDraft(testLaunchAccount, { to: "0x0000000d", value: 10n, data: "lock" });
const create = fakeDraft(testLaunchAccount, { to: "0x0000000d", value: 0n, data: "create" });

// A launch's step as its wallet's store keeps it once a block ran it.
function ran(step: number, status: "success" | "reverted"): TransactionRecord {
  return {
    step,
    account,
    hash: `0x${String(step).padStart(64, "0")}`,
    state: status === "success" ? "final" : "reverted",
    receipt: { status, gasUsed: 2n, feePerGasBase: 3n, block: { number: 7n } },
  } as unknown as TransactionRecord;
}

const quote = tokenLaunchQuoteDocument.encode({
  venue: testLaunch.venue,
  settings: [],
  token: testCoin,
  tokenDecimals: 18,
  fee: { asset: testCoin, base: 10n },
  pinWaitUntilMs: testNowMs,
  quotedAtMs: testNowMs,
});

const record = {
  id: intent,
  agentId: testAgent,
  walletId: testLaunchWallet,
  kind: "launchToken",
  state: "executing",
  request: requestDocument.encode({ ...testLaunch, agent: testAgent }),
  quote,
} as unknown as IntentRecord;

// The executor's run of the plan, with the steps the store holds and a positions store that
// answers each departure as `answer` says, keeping what it was asked.
function runOf(steps: readonly TxDraft[], stored: readonly TransactionRecord[], answer = ok(1)) {
  const asked: unknown[] = [];
  const warned: string[] = [];
  if (!chain.ok) {
    throw new Error("The test chains hold no fake:1.");
  }
  const run = {
    plan: { chain: chain.value, steps },
    signal: new AbortController().signal,
    parts: {
      clock: createManualClock(testNowMs),
      stores: { transactions: { ofIntent: async () => Promise.resolve(stored) } },
      valuedPositions: {
        depart: async (write: unknown) => {
          asked.push(write);
          return Promise.resolve(answer);
        },
      },
      log: { warn: (event: string) => warned.push(event) },
    },
  } as unknown as ExecutionRun;
  return { run, asked, warned };
}

const snapshot = { record } as unknown as IntentSnapshot;

describe("a launch that ends with no token once its lock landed", () => {
  it("takes the lock's fee and its network fee out of the coin, and names the fee", async () => {
    const { run, asked } = runOf([lock, create], [ran(0, "success"), ran(1, "reverted")]);
    await expect(departSpentLock(run, snapshot, 1)).resolves.toStrictEqual({
      asset: testCoin,
      base: 10n,
    });
    expect(asked).toMatchObject([
      {
        intentId: intent,
        departures: [
          {
            walletId: testLaunchWallet,
            sent: { asset: testCoin, base: 10n },
            gas: { base: 6n },
            txHash: ran(0, "success").hash,
          },
        ],
      },
    ]);
  });

  it("takes nothing for a launch whose plan holds no lock", async () => {
    const { run, asked } = runOf([create], [ran(0, "reverted")]);
    await expect(departSpentLock(run, snapshot, 0)).resolves.toBeUndefined();
    expect(asked).toStrictEqual([]);
  });

  it("still names the fee when the positions refuse the departure, and says so", async () => {
    const refused = { ok: false, error: "stale" } as const;
    const { run, warned } = runOf([lock, create], [ran(0, "success")], refused as never);
    await expect(departSpentLock(run, snapshot, 1)).resolves.toMatchObject({ base: 10n });
    expect(warned).toStrictEqual(["executor.lock_fee_unbooked"]);
  });
});
