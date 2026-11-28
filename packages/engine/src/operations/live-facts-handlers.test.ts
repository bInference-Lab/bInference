import { accountRefSchema } from "@binference/chain";
import { BinferenceError, err, ok } from "@binference/core";
import { createManualClock } from "@binference/core/testing";
import type { BalanceView } from "@binference/protocol";
import { describe, expect, it } from "vitest";
import type { AddressEntryRecord } from "../agents/address-entry-record.js";
import { fixtureId } from "../contracts/store-fixtures.js";
import {
  expectOk,
  testAgent,
  testCoin,
  testNowMs,
  testSwap,
  testWallet,
} from "../intents/test-intents.js";
import { createdOrder, startOrderEngine, tapCard } from "../orders/test-orders.js";
import { createLiveFactsHandlers } from "./live-facts-handlers.js";
import { startTestEngine, testCall, testCallers, testChains } from "./test-engine.js";

// The test wallet's coin, held live and on paper.
const liveCoin: BalanceView = {
  wallet: testWallet,
  amount: { asset: testCoin, base: 3n },
  paper: false,
};
const paperCoin: BalanceView = { ...liveCoin, amount: { asset: testCoin, base: 9n }, paper: true };

const base = "eip155:8453";

// The owner's `n`th saved address on Base, saved `n` milliseconds after the first.
function savedOnBase(n: number): AddressEntryRecord {
  const address = `0x${n.toString(16).padStart(40, "0")}`;
  return {
    id: fixtureId("adr", n),
    agentId: testAgent,
    account: accountRefSchema.parse(`${base}:${address}`),
    recipientBytes: address,
    label: `Base ${String(n)}`,
    usableAtMs: testNowMs,
    inCeilingAtMs: testNowMs,
    createdAtMs: testNowMs + n,
  };
}

describe("the live facts", () => {
  it("answer the agent's mode, balances, orders and spend against its caps in one read", async () => {
    const test = await startOrderEngine({ timeZone: "Asia/Shanghai" });
    const { handlers } = test.engine;
    const swap = expectOk(await handlers["intent/propose"](testCall(testSwap())));
    await tapCard(test, swap.intent, "confirm");
    const { order, intent } = await createdOrder(test);
    await tapCard(test, intent, "confirm");
    const facts = expectOk(
      await handlers["facts/get"](testCall({ agent: testAgent }, testCallers.runtime)),
    );
    expect(facts).toMatchObject({
      agent: testAgent,
      at: testNowMs,
      timeZone: "Asia/Shanghai",
      mode: "paper",
      frozen: false,
      approvalMode: "manual",
      sendLevel: 0,
      orders: [{ order, kind: "stopLoss", state: "active" }],
      perTradeUsdMicros: 1_000_000_000n,
      rollingDayUsdMicros: 5_000_000_000n,
    });
    expect(facts.spentTodayUsdMicros).toBeGreaterThan(0n);
    expect(facts.balances?.every((balance) => balance.paper)).toBe(true);
    expect(facts.balances?.map((balance) => balance.amount.asset)).toContain(testCoin);
    expect(Object.keys(facts.assets)).toContain(testCoin);
  });

  it("name the owner's saved addresses by entry, label and chain, the oldest 20", async () => {
    const test = await startTestEngine();
    const entries = Array.from({ length: 22 }, (_, place) => savedOnBase(22 - place));
    for (const entry of entries) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- the owner saves one address at a time
      await test.stores.agents.addAddress(entry, { signal: new AbortController().signal });
    }
    const facts = expectOk(await test.engine.handlers["facts/get"](testCall({ agent: testAgent })));
    expect(facts.addresses).toHaveLength(20);
    expect(facts.addresses?.[0]).toStrictEqual({
      entry: fixtureId("adr", 1),
      label: "Base 1",
      chain: base,
    });
    expect(facts.addresses?.at(-1)?.label).toBe("Base 20");
    expect(facts.moreAddresses).toBe(true);
  });

  it("name no saved address and no more for an agent whose book is empty", async () => {
    const test = await startTestEngine();
    const facts = expectOk(await test.engine.handlers["facts/get"](testCall({ agent: testAgent })));
    expect(facts).toMatchObject({ addresses: [] });
    expect(facts).not.toHaveProperty("moreAddresses");
  });

  it("answer not_found for an agent the engine does not hold", async () => {
    const { engine } = await startTestEngine();
    const unknown = "agt_0190f1c2-3a4b-7c5d-8e6f-000000000099" as never;
    expect(await engine.handlers["facts/get"](testCall({ agent: unknown }))).toStrictEqual(
      err("agent.not_found"),
    );
  });

  it("leave the balances out when a chain cannot be read now, and keep the rest", async () => {
    const test = await startTestEngine();
    const facts = createLiveFactsHandlers({
      agents: test.stores.agents,
      orders: test.stores.orders,
      intents: test.stores.intents,
      portfolio: async () =>
        await Promise.reject(new BinferenceError({ code: "chain.rpc_down", message: "Down." })),
      chains: testChains(),
      clock: createManualClock(testNowMs),
      ownerTimeZone: () => "UTC",
    });
    const read = expectOk(await facts["facts/get"](testCall({ agent: testAgent })));
    expect(read).not.toHaveProperty("balances");
    expect(read.mode).toBe("paper");
  });

  it("leave the balances out when they cannot be read now, and keep the rest", async () => {
    const test = await startTestEngine();
    const facts = createLiveFactsHandlers({
      agents: test.stores.agents,
      orders: test.stores.orders,
      intents: test.stores.intents,
      portfolio: async () => await Promise.resolve(err("chain.rpc_down")),
      chains: testChains(),
      clock: createManualClock(testNowMs),
      ownerTimeZone: () => "UTC",
    });
    const read = expectOk(await facts["facts/get"](testCall({ agent: testAgent })));
    expect(read).not.toHaveProperty("balances");
    expect(read).toMatchObject({ mode: "paper", orders: [], spentTodayUsdMicros: 0n });
  });

  it("count a paper agent's total as nothing while it holds nothing on paper", async () => {
    const test = await startTestEngine();
    const liveOnly = { balances: [], positions: [], totalUsdMicros: 7_000_000n, assets: {} };
    const facts = createLiveFactsHandlers({
      agents: test.stores.agents,
      orders: test.stores.orders,
      intents: test.stores.intents,
      portfolio: async () => await Promise.resolve(ok(liveOnly)),
      chains: testChains(),
      clock: createManualClock(testNowMs),
      ownerTimeZone: () => "UTC",
    });
    const read = expectOk(await facts["facts/get"](testCall({ agent: testAgent })));
    expect(read).toMatchObject({ mode: "paper", balances: [], totalUsdMicros: 0n });
  });

  it("give a live agent its live balances and total, never its paper ones", async () => {
    const test = await startTestEngine({ agent: { mode: "live" } });
    const both = {
      balances: [liveCoin, paperCoin],
      positions: [],
      totalUsdMicros: 7_000_000n,
      paperTotalUsdMicros: 2_000_000n,
      assets: {},
    };
    const facts = createLiveFactsHandlers({
      agents: test.stores.agents,
      orders: test.stores.orders,
      intents: test.stores.intents,
      portfolio: async () => await Promise.resolve(ok(both)),
      chains: testChains(),
      clock: createManualClock(testNowMs),
      ownerTimeZone: () => "UTC",
    });
    const read = expectOk(await facts["facts/get"](testCall({ agent: testAgent })));
    expect(read).toMatchObject({ mode: "live", balances: [liveCoin], totalUsdMicros: 7_000_000n });
  });
});
