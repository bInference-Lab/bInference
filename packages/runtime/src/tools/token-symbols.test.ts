import { BinferenceError } from "@binference/core";
import { describe, expect, it } from "vitest";
import { createTestTurn } from "../loop/test-turns.js";
import {
  agent,
  callTool,
  coin,
  coinInfo,
  intentWire,
  outcomeOf,
  token,
  toolTurn,
  wallet,
} from "../testing/agent-tool-fixtures.js";
import { createFakeToolClient } from "../testing/fake-tool-client.js";
import { callsReply, textReply } from "../testing/scripted-transport.js";
import { agentToolBox } from "./agent-tools.js";

const usdc = "fake:1/token:0x0000000b";
const usdcView = { asset: usdc, symbol: "USDC", name: "USD Coin", decimals: 18, verified: true };
const main = {
  wallet,
  agent,
  address: "fake:1:0x0000000a",
  label: "Main",
  createdAt: 1,
};
const oneUsdc = "1000000000000000000";
const toBase = { amount: { asset: "USDC", base: oneUsdc }, toChain: "fake:2" };

// The engine's answers to an agent with one wallet on fake:1, whose registry lists USDC.
const answers = {
  "wallet/list": { items: [main] },
  "asset/search": { items: [usdcView] },
  "bridge/quote": { items: [], assets: {} },
  "intent/propose": intentWire("awaiting_confirmation"),
};

describe("a token named by its symbol", () => {
  it("reaches the bridge quote as the registry's asset id, with no token_search", async () => {
    const client = createFakeToolClient(answers);
    const { turn, recorder } = createTestTurn({
      box: agentToolBox({ agent, client, turn: toolTurn }),
      replies: [
        callsReply([{ id: "a", name: "bridge_quote", args: toBase }]),
        textReply("About 0.01 USDC in fees."),
      ],
    });
    await turn.run();
    const quoted = client.calls().filter(({ op }) => op === "bridge/quote");
    expect(quoted).toStrictEqual([
      {
        op: "bridge/quote",
        args: { amount: { asset: usdc, base: oneUsdc }, toChain: "fake:2", agent },
      },
    ]);
    expect(recorder.steps.filter(({ kind }) => kind === "call")).toStrictEqual([
      { kind: "call", id: "a", name: "bridge_quote" },
    ]);
    expect(recorder.steps).toContainEqual(
      expect.objectContaining({
        kind: "result",
        id: "a",
        text: expect.stringContaining(`USDC as asset ${usdc}`) as unknown,
      }),
    );
  });

  it("reaches a swap proposal as the asset ids, both sides", async () => {
    const swap = { from: "fake", to: "USDC", amount: { base: "1" }, reason: "Asked." };
    const search = {
      ...answers,
      "asset/search": { items: [{ asset: coin, ...coinInfo }, usdcView] },
    };
    const run = callTool(search, { name: "swap", args: swap });
    await outcomeOf(run);
    const proposed = run.client.calls().find(({ op }) => op === "intent/propose");
    expect(proposed?.args).toMatchObject({ from: coin, to: usdc, kind: "swap", agent });
  });

  it("throws a proposal's unknown end, so the loop never sends it again", async () => {
    const lost = new BinferenceError({ code: "client.disconnected", message: "Gone." });
    const bridge = { ...toBase, to: { rescue: true }, reason: "Asked." };
    const run = callTool({ ...answers, "intent/propose": lost }, { name: "bridge", args: bridge });
    await expect(run.outcome).rejects.toMatchObject({ code: "client.disconnected" });
  });

  it("refuses the call before the engine's when its read fails", async () => {
    const refused = new BinferenceError({ code: "agent.not_found", message: "No agent." });
    const run = callTool(
      { ...answers, "wallet/list": refused },
      { name: "bridge_quote", args: toBase },
    );
    await expect(run.outcome).resolves.toStrictEqual({
      text: "bridge_quote failed with agent.not_found: No agent.",
      isError: true,
    });
    expect(run.client.calls().map(({ op }) => op)).toStrictEqual(["wallet/list"]);
  });

  it.each([
    ["two verified tokens share it", { items: [usdcView, { ...usdcView, asset: token }] }],
    ["only an unlisted token holds it", { items: [{ ...usdcView, verified: false }] }],
    ["the registry lists none", { items: [] }],
    ["a name holds it but no symbol is it", { items: [{ ...usdcView, symbol: "USDC.e" }] }],
  ])("fails before the engine's call when %s", async (_case, found) => {
    const run = callTool(
      { ...answers, "asset/search": found },
      { name: "bridge_quote", args: toBase },
    );
    const outcome = await outcomeOf(run);
    expect(outcome.isError).toBe(true);
    expect(outcome.text).toContain("token_search");
    expect(run.client.calls().map(({ op }) => op)).not.toContain("bridge/quote");
  });

  it("searches the chain the agent's wallets are on", async () => {
    const run = callTool(
      { ...answers, "wallet/list": { items: [{ ...main, address: "fake:3:0x0000000a" }] } },
      { name: "bridge_quote", args: toBase },
    );
    const outcome = await outcomeOf(run);
    const searched = run.client.calls().filter(({ op }) => op === "asset/search");
    expect(searched).toStrictEqual([
      { op: "asset/search", args: { chain: "fake:3", query: "USDC", agent } },
    ]);
    expect(outcome.isError).toBe(false);
  });

  it("sends an asset id as it was written, with no read before it", async () => {
    const args = { amount: { asset: usdc, base: oneUsdc }, toChain: "fake:2" };
    const run = callTool(answers, { name: "bridge_quote", args });
    await outcomeOf(run);
    expect(run.client.calls().map(({ op }) => op)).toStrictEqual(["bridge/quote"]);
  });
});
