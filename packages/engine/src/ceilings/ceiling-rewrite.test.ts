import { chainRefSchema } from "@binference/chain";
import { idSchema } from "@binference/core";
import { createManualClock } from "@binference/core/testing";
import type { CeilingSignInView } from "@binference/protocol";
import { describe, expect, it } from "vitest";
import type { CeilingRead } from "../install/ceiling-change.js";
import { testWalletRecord } from "../install/test-wallet-record.js";
import { testAgent, testNowMs } from "../intents/test-intents.js";
import { startTestEngine, testChains } from "../operations/test-engine.js";
import type { EnginePush } from "../pushes/engine-push.js";
import { announceRewrite } from "./ceiling-rewrite.js";

const chain = chainRefSchema.parse("fake:1");
const wallet = testWalletRecord({
  id: idSchema("wal").parse("wal_0190f1c2-3a4b-7c5d-8e6f-0000000000c5"),
  agentId: testAgent,
  label: "launches",
  createdAtMs: testNowMs,
  role: "launch",
});
const live = { signal: new AbortController().signal };
const signIn: CeilingSignInView = { chain, venue: "pad", prefix: "Sign in ", mostBytes: 14n };

// A launch wallet's ceiling, read with the sign-ins given, otherwise the same.
function heldWith(signIns: readonly CeilingSignInView[]) {
  const read: CeilingRead = {
    chains: [chain],
    contracts: [],
    perTxNativeBase: 10n ** 18n,
    recipients: [],
    bridged: [],
    dayCaps: [],
    launchCalls: ["approve"],
    functions: [],
    ...(signIns.length === 0 ? {} : { signIns }),
    policy: null,
  };
  return [{ wallet, read, readAt: testNowMs }];
}

// The ceiling notices and journaled paths of one rewrite from the sign-ins before to those after.
async function announced(
  before: readonly CeilingSignInView[],
  after: readonly CeilingSignInView[],
): Promise<readonly unknown[]> {
  const test = await startTestEngine();
  const [agent] = await test.stores.agents.list({ signal: live.signal });
  const pushes: EnginePush[] = [];
  const parts = {
    journal: test.stores.configJournal,
    publish: (push: EnginePush) => pushes.push(push),
    chains: testChains(),
    clock: createManualClock(testNowMs),
  };
  if (agent === undefined) {
    throw new Error("The test agent is stored.");
  }
  const author = { by: "cli", surface: "cli" };
  const moved = { agent, author, signal: live.signal };
  await announceRewrite(parts, moved, { before: heldWith(before), after: heldWith(after) });
  return pushes.map((push) => push.data);
}

describe("a rewrite of a launch wallet's sign-ins", () => {
  it.each([
    ["adds one", [], [signIn]],
    ["takes one out", [signIn], []],
    ["lets one take more bytes", [signIn], [{ ...signIn, mostBytes: 99n }]],
    ["lets one start with another case", [signIn], [{ ...signIn, prefix: "sign in " }]],
  ] as const)(
    "is journaled and announced as a change of the venues' calls when it %s",
    async (_name, before, after) => {
      const data = await announced(before, after);
      expect(data).toMatchObject([
        { path: "agents.main.ceiling" },
        { key: "notice.ceilingChange", values: { change: "venues" } },
      ]);
    },
  );

  it("is neither journaled nor announced when the sign-ins stay", async () => {
    await expect(announced([signIn], [signIn])).resolves.toStrictEqual([]);
  });
});
