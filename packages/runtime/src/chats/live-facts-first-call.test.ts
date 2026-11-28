import type { Id } from "@binference/core";
import { type LiveFactsView, liveFactsViewSchema } from "@binference/protocol";
import { describe, expect, it } from "vitest";
import type { ModelEvent } from "../loop/model-event.js";
import type { TestTool } from "../loop/test-turns.js";
import type { ModelRequest } from "../loop/turn-records.js";
import { startChatRig } from "../testing/chat-rig.js";
import { createMemoryContextSource } from "../testing/memory-context-source.js";
import { callsReply, textReply } from "../testing/scripted-transport.js";

const usdc = "eip155:56/erc20:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d";
const baseWallet = "adr_0190f1c2-3a4b-7c5d-8e6f-000000000001";

// A paper agent holding 10 USDC, whose owner saved one Base address.
function factsWithBook(agent: Id<"agt">): LiveFactsView {
  return liveFactsViewSchema.parse({
    agent,
    at: 0,
    timeZone: "UTC",
    mode: "paper",
    frozen: false,
    approvalMode: "manual",
    sendLevel: 0,
    balances: [
      {
        wallet: "wal_0190f1c2-3a4b-7c5d-8e6f-000000000001",
        amount: { asset: usdc, base: "10000000000000000000" },
        usdMicros: "10000000",
        paper: true,
      },
    ],
    totalUsdMicros: "10000000",
    orders: [],
    spentTodayUsdMicros: "0",
    perTradeUsdMicros: "100000000",
    rollingDayUsdMicros: "500000000",
    assets: { [usdc]: { symbol: "USDC", name: "USD Coin", decimals: 18, verified: true } },
    addresses: [{ entry: baseWallet, label: "My Base wallet", chain: "eip155:8453" }],
  });
}

const bridge = {
  name: "bridge",
  args: {
    token: usdc,
    amount: "8000000000000000000",
    toChain: "eip155:8453",
    to: { entry: baseWallet },
  },
};
const lookUps = [{ name: "addresses" }, { name: "token_search", args: { query: "USDC" } }];

// A model that bridges at once when the call it reads names the owner's Base wallet and USDC's
// asset, and else reads the address book and searches the token first, as a model must.
async function* bridgeOrLookUp(
  signal: AbortSignal,
  request: ModelRequest,
): AsyncGenerator<ModelEvent> {
  signal.throwIfAborted();
  const tail = request.tail ?? "";
  const isKnown = tail.includes(baseWallet) && tail.includes(usdc);
  yield* callsReply(isKnown ? [bridge] : lookUps);
}

// A tool that notes how many model calls the turn made before it ran.
function noted(
  tool: Pick<TestTool, "name" | "kind">,
  ran: { readonly runs: string[]; readonly calls: () => number },
): TestTool {
  return {
    ...tool,
    run: async () => {
      ran.runs.push(`${tool.name} after ${String(ran.calls())}`);
      return Promise.resolve({ text: "done", isError: false });
    },
  };
}

describe("a turn's first model call", () => {
  it("reaches the bridge with one model call, from the saved address and token the facts name", async () => {
    const runs: string[] = [];
    const context = createMemoryContextSource();
    const withBook = { ...context, liveFacts: async (agent: Id<"agt">) => factsWithBook(agent) };
    const rig = await startChatRig({
      replies: [bridgeOrLookUp, bridgeOrLookUp, textReply("Proposed.")],
      context: withBook,
      tools: (now) => {
        const ran = { runs, calls: () => now().transport.requests.length };
        return [
          noted({ name: "addresses", kind: "read" }, ran),
          noted({ name: "token_search", kind: "read" }, ran),
          noted({ name: "bridge", kind: "propose" }, ran),
        ];
      },
    });
    await rig.post("bridge 8 USDC to my Base wallet");
    await rig.runner.rested();
    expect(runs).toStrictEqual(["bridge after 1"]);
  });
});
