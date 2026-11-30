import { accountRefSchema, type TxDraft } from "@binference/chain";
import { createFakeFamily } from "@binference/chain/testing";
import { idSchema } from "@binference/core";
import { createManualClock } from "@binference/core/testing";
import { describe, expect, it } from "vitest";
import type { IntentSnapshot } from "../intents/create-stored-intents.js";
import { requestDocument } from "../intents/intent-documents.schema.js";
import type { IntentRecord } from "../intents/intent-record.js";
import { testAgent, testCoin, testNowMs } from "../intents/test-intents.js";
import { tokenLaunchQuoteDocument } from "../intents/token-launch-quote.js";
import { testLaunch, testLaunchAccount, testLaunchWallet } from "../money-path/test-launches.js";
import type { EnginePush } from "../pushes/engine-push.js";
import { endFailedStep } from "./end-failed-step.js";
import type { ExecutionRun } from "./executor-run.js";
import { launchUnsentNotice, tellLaunchApprovalLeft } from "./launch-unsent-notice.js";

const family = createFakeFamily();
const token = accountRefSchema.parse("fake:1:0x0000000a");
const portal = accountRefSchema.parse("fake:1:0x0000000d");
const intent = idSchema("int").parse("int_0190f1c2-3a4b-7c5d-8e6f-000000000289");

// A launch's approval of the launchpad for its token first buy, then its create call.
function stepsOf(): readonly TxDraft[] {
  const approval = family.approvalDraft({
    from: testLaunchAccount,
    token,
    spender: portal,
    amountBase: 6_000n,
  });
  if (!approval.ok) {
    throw new Error("The fake family drafts no approval.");
  }
  return [approval.value, { ...approval.value, payload: "create" }];
}

// The run of the launch's plan, as the executor holds it, with what it published.
function runAt(nowMs: number) {
  const published: EnginePush[] = [];
  const parts = {
    clock: createManualClock(nowMs),
    publish: (push: EnginePush) => published.push(push),
  };
  const run = { plan: { chain: { family }, steps: stepsOf() }, parts } as unknown as ExecutionRun;
  return { run, published };
}
const { run } = runAt(testNowMs);

// The launch ended in `state`, as the executor stored it.
function ended(state: "cancelled" | "failed_onchain"): IntentRecord {
  return {
    id: intent,
    agentId: testAgent,
    walletId: testLaunchWallet,
    kind: "launchToken",
    state,
    request: requestDocument.encode({ ...testLaunch, agent: testAgent }),
    hasOutsideContent: false,
    isPaper: false,
    proposer: "telegram",
    createdAtMs: testNowMs,
    changedAtMs: testNowMs,
    version: 7,
  };
}

// The launch's stored quote, with no upload's pin: its picture and words were never sent anywhere.
const unpinned = tokenLaunchQuoteDocument.encode({
  venue: testLaunch.venue,
  settings: [],
  token: testCoin,
  tokenDecimals: 18,
  fee: { asset: testCoin, base: 0n },
  pinWaitUntilMs: testNowMs,
  quotedAtMs: testNowMs,
});

// A launch whose launchpad's signature lapses 80 seconds from now: its card closes at 60 seconds.
const lapsing = tokenLaunchQuoteDocument.encode({
  ...tokenLaunchQuoteDocument.decode(unpinned),
  pin: { handle: "signed" },
  lapsesAtMs: testNowMs + 80_000,
});

describe("the owner's notice of a launch whose step was never signed", () => {
  it("says the picture and words stayed private when the launch's quote holds no pin", () => {
    const quoted = { ...ended("cancelled"), quote: unpinned };
    expect(launchUnsentNotice(run, quoted, 0).data).toMatchObject({
      key: "notice.launchNotSigned",
      values: { private: "yes" },
    });
  });

  it("says no token was made and names the approval that still stands once it landed", () => {
    const values = {
      symbol: testLaunch.symbol,
      venue: testLaunch.venue,
      private: "no",
      cause: "stopped",
    };
    expect(launchUnsentNotice(run, ended("failed_onchain"), 1).data).toStrictEqual({
      key: "notice.launchStepUnsent",
      agent: testAgent,
      intent,
      values: { ...values, spender: "0x0000000d" },
      amounts: { approved: { asset: "fake:1/token:0x0000000a", base: "6000" } },
    });
    expect(launchUnsentNotice(run, ended("cancelled"), 0).data).toStrictEqual({
      key: "notice.launchNotSigned",
      agent: testAgent,
      intent,
      values,
    });
  });

  it("names the launchpad's spender shortened, as a card shows an address", () => {
    const spender = accountRefSchema.parse("eip155:56:0x5c952063c7fc8610FFDB798152D69F0B9550762b");
    const approval = {
      asset: "eip155:56/erc20:0x55d398326f99059fF775485246999027B3197955",
      spender,
    };
    const read = {
      ok: true,
      value: { nativeValue: 0n, approval: { ...approval, amountBase: 1n } },
    };
    const evm = { readDraft: () => read };
    const parts = { clock: createManualClock(testNowMs) };
    const plan = { chain: { family: evm }, steps: stepsOf() };
    const real = { plan, parts } as unknown as ExecutionRun;
    expect(launchUnsentNotice(real, ended("failed_onchain"), 1).data).toMatchObject({
      values: { spender: "0x5c95…762b" },
    });
  });

  it("says the launchpad's signature ran out when the card closed before the create call", () => {
    const quoted = { ...ended("failed_onchain"), quote: lapsing };
    const notices = [testNowMs + 59_999, testNowMs + 60_000].map(
      (nowMs) => launchUnsentNotice(runAt(nowMs).run, quoted, 1).data,
    );
    expect(notices).toMatchObject([
      { values: { cause: "stopped" } },
      { values: { cause: "lapsed" } },
    ]);
  });
});

describe("the owner's notice of a launch whose create call failed on chain", () => {
  it.each([
    [false, "reverted"],
    [true, "cancelled"],
  ])(
    "names the approval that stands, its spender and the token when cancelled is %s",
    (isCancel, how) => {
      const { run: failing, published } = runAt(testNowMs);
      tellLaunchApprovalLeft(failing, ended("failed_onchain"), { isCancel, step: 1 });
      expect(published.map((push) => push.data)).toStrictEqual([
        {
          key: "notice.launchApprovalLeft",
          agent: testAgent,
          intent,
          values: {
            symbol: testLaunch.symbol,
            venue: testLaunch.venue,
            private: "no",
            how,
            spender: "0x0000000d",
          },
          amounts: { approved: { asset: "fake:1/token:0x0000000a", base: "6000" } },
        },
      ]);
    },
  );

  it("is told when the executor ends a launch whose create call reverted", async () => {
    const { run: failing, published } = runAt(testNowMs);
    const record = ended("failed_onchain");
    const parts = {
      ...failing.parts,
      machine: { apply: () => ({ ok: true, value: {} }) },
      stored: { move: async () => Promise.resolve({ ok: true, value: { record } }) },
    };
    const snapshot = { record, stored: { status: {}, version: 7 } } as unknown as IntentSnapshot;
    const moving = {
      ...failing,
      parts,
      signal: new AbortController().signal,
    } as unknown as ExecutionRun;
    await endFailedStep(moving, snapshot, { isCancel: false, step: 1 });
    expect(published.map((push) => push.data)).toMatchObject([
      { key: "notice.launchApprovalLeft", values: { how: "reverted" } },
    ]);
  });

  it("tells nothing when no approval landed before the failed step", () => {
    const { run: failing, published } = runAt(testNowMs);
    tellLaunchApprovalLeft(failing, ended("failed_onchain"), { isCancel: false, step: 0 });
    expect(published).toStrictEqual([]);
  });
});
