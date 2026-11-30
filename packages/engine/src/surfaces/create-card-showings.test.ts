import type { Venue } from "@binference/chain";
import { createFakeVenue } from "@binference/chain/testing";
import { BinferenceError, type Bps, bpsSchema, type Id, idSchema } from "@binference/core";
import { describe, expect, it } from "vitest";
import type { CardRecord } from "../intents/card-record.js";
import { quoteDocument, requestDocument } from "../intents/intent-documents.schema.js";
import type { IntentRecord } from "../intents/intent-record.js";
import {
  expectOk,
  testAgent,
  testCoin,
  testNowMs,
  testSwap,
  testToken,
  testWallet,
} from "../intents/test-intents.js";
import type { EngineCaller } from "../operations/engine-call.js";
import {
  startTestEngine,
  type TestEngine,
  type TestEngineOptions,
  testCall,
  testCallers,
  testChains,
} from "../operations/test-engine.js";
import { createdOrder, startOrderEngine, testStopLoss } from "../orders/test-orders.js";
import { looseningWaitMs } from "../policy/send-level-change.js";
import type { AgentStore, IntentStore, RiskCheck } from "../ports.js";
import { sha256Hex } from "../records/sha256-hex.js";
import { createVenueHost } from "../venues/venue-host.js";
import { cardFactsOf } from "./card-facts-of.js";
import type { CardSummary } from "./card-summary.js";
import { createCardShowings, maxWaitingCards } from "./create-card-showings.js";
import { present, worseAfterFirstQuote } from "./test-venues.js";

const live = { signal: new AbortController().signal };
const device = "dev_0190f1c2-3a4b-7c5d-8e6f-000000000001";

interface Shown {
  readonly test: TestEngine;
  readonly intent: Id<"int">;
  readonly card: CardRecord;
}

async function proposed(options: TestEngineOptions = {}): Promise<Shown> {
  const test = await startTestEngine(options);
  const view = expectOk(
    await test.engine.handlers["intent/propose"](testCall(testSwap(), testCallers.mcp)),
  );
  const [card] = await test.stores.intents.cards(view.intent, live);
  return { test, intent: view.intent, card: present(card) };
}

interface StoresSeen {
  readonly intents?: IntentStore;
  readonly agents?: AgentStore;
  readonly venues?: readonly Venue[];
  readonly isLocked?: () => boolean;
}

function showingsOf(test: TestEngine, stores: StoresSeen = {}) {
  const chains = testChains();
  const venues = stores.venues ?? [createFakeVenue()];
  return createCardShowings({
    intents: stores.intents ?? test.stores.intents,
    agents: stores.agents ?? test.stores.agents,
    orders: test.stores.orders,
    webhookRules: test.stores.webhookRules,
    transactions: test.stores.transactions,
    access: test.stores.access,
    install: test.stores.install,
    chains,
    venues: createVenueHost({ venues, chains, clock: test.clock, callTimeoutMs: 5_000 }),
    ...(stores.isLocked === undefined ? {} : { isLocked: stores.isLocked }),
  });
}

async function answer(shown: Shown, decision: "confirm" | "deny"): Promise<void> {
  const answeredBy = { surface: "telegram", by: "tg:1" } as const;
  const card = { intent: shown.intent, decision, cardVersion: shown.card.version, answeredBy };
  expectOk(await shown.test.engine.answer(card, live));
}

// What a receipt keeps of the open card: its header as a receipt names it and its action line,
// with the assets they name.
async function summaryOf(shown: Shown): Promise<CardSummary> {
  const ref = { intent: shown.intent, card: shown.card.id };
  const { card, assets } = present(await showingsOf(shown.test).opened(ref, live));
  const [header, action] = card.lines;
  const done = { key: "card.header.done", values: present(header).values } as const;
  return { lines: [done, present(action)], assets };
}

async function recordOf(shown: Shown): Promise<IntentRecord> {
  return present(await shown.test.stores.intents.get(shown.intent, live));
}

describe("the card showings", () => {
  it("draw an open card version from the stored intent, with its reference and assets", async () => {
    const shown = await proposed();
    const ref = { intent: shown.intent, card: shown.card.id };
    const showing = present(await showingsOf(shown.test).opened(ref, live));
    expect(showing.callbackRef).toBe(shown.card.callbackRef);
    expect([showing.card.version, showing.card.expiresAtMs]).toStrictEqual([1, testNowMs + 60_000]);
    const [, action, route, check] = showing.card.lines;
    expect(showing.card.lines.map((line) => line.key)).toStrictEqual([
      "card.header",
      "card.swap.action",
      "card.route",
      "card.check",
      "card.warn.paper",
      "card.reason",
      "card.expiry",
    ]);
    expect(action?.values).toStrictEqual({
      in: { type: "amount", amount: { asset: testCoin, base: 1_000_000n } },
      minOut: { type: "amount", amount: { asset: testToken, base: 1_990_000n } },
    });
    expect(route?.values).toMatchObject({
      route: {
        type: "route",
        venue: "fake-swap",
        legs: [{ venue: "fake-swap", shareBps: 10_000 }],
      },
      slippage: { type: "percent", bps: 50 },
    });
    expect(check?.values).toMatchObject({
      received: { type: "amount", amount: { asset: testToken, base: 2_000_000n } },
      verified: { type: "choice", choice: "yes" },
    });
    expect(Object.keys(showing.assets)).toStrictEqual([testCoin, testToken]);
  });

  it("draw an owner's auto order with no reason line when the owner gave none", async () => {
    const test = await startOrderEngine();
    const { reason: _reason, ...unreasoned } = testStopLoss();
    const given = await createdOrder(test, testStopLoss());
    const bare = await createdOrder(test, unreasoned);
    const keysOf = async (intent: Id<"int">) => {
      const [card] = await test.stores.intents.cards(intent, live);
      const shown = await showingsOf(test).opened({ intent, card: present(card).id }, live);
      return present(shown).card.lines.map(({ key }) => key);
    };
    const withReason = await keysOf(given.intent);
    expect(withReason).toContain("card.reason");
    expect(await keysOf(bare.intent)).toStrictEqual(
      withReason.filter((key) => key !== "card.reason"),
    );
  });

  it("say a trade has no time limit when a venue on its route declares no deadline", async () => {
    const venues = [createFakeVenue({ noDeadline: true })];
    const shown = await proposed({ venues });
    const ref = { intent: shown.intent, card: shown.card.id };
    const keysOf = async (seen: StoresSeen) =>
      present(await showingsOf(shown.test, seen).opened(ref, live)).card.lines.map(
        (line) => line.key,
      );
    expect(await keysOf({ venues })).toStrictEqual([
      "card.header",
      "card.swap.action",
      "card.route",
      "card.check",
      "card.warn.noDeadline",
      "card.warn.paper",
      "card.reason",
      "card.expiry",
    ]);
    expect(await keysOf({})).not.toContain("card.warn.noDeadline");
  });

  it("say what tax the risk step measured, the highest of the buy and the sale", async () => {
    const view = { verdict: "warn", flags: [], onCurve: false, checkedAt: testNowMs } as const;
    const risk: RiskCheck = {
      assess: async () =>
        await Promise.resolve({ view: { ...view, buyTaxBps: 200 as Bps, sellTaxBps: 450 as Bps } }),
    };
    const shown = await proposed({ risk });
    const ref = { intent: shown.intent, card: shown.card.id };
    const showing = present(await showingsOf(shown.test).opened(ref, live));
    const tax = showing.card.lines.find((line) => line.key === "card.warn.highTax");
    expect(tax?.values).toStrictEqual({ tax: { type: "percent", bps: 450 } });
  });

  it("say the buy's tax when the buy takes more than the sale", async () => {
    const view = { verdict: "warn", flags: [], onCurve: false, checkedAt: testNowMs } as const;
    const risk: RiskCheck = {
      assess: async () =>
        await Promise.resolve({ view: { ...view, buyTaxBps: 450 as Bps, sellTaxBps: 200 as Bps } }),
    };
    const shown = await proposed({ risk });
    const ref = { intent: shown.intent, card: shown.card.id };
    const showing = present(await showingsOf(shown.test).opened(ref, live));
    const tax = showing.card.lines.find((line) => line.key === "card.warn.highTax");
    expect(tax?.values).toStrictEqual({ tax: { type: "percent", bps: 450 } });
  });

  it("say a paper sale of a token nothing can simulate fills as an estimate, with no check line", async () => {
    const unset = new BinferenceError({
      code: "chain.balance_unset",
      message: "No slot holds this token's balances.",
      details: { asset: testToken },
    });
    const test = await startTestEngine({
      simulator: { simulate: async () => await Promise.reject(unset) },
    });
    const sale = testSwap({ from: testToken, to: testCoin, amount: { base: 1_000_000n } });
    const view = expectOk(await test.engine.handlers["intent/propose"](testCall(sale)));
    expect([view.state, view.simulation?.estimated]).toStrictEqual(["awaiting_confirmation", true]);
    const [card] = await test.stores.intents.cards(view.intent, live);
    const ref = { intent: view.intent, card: present(card).id };
    const showing = present(await showingsOf(test).opened(ref, live));
    const keys = showing.card.lines.map((line) => line.key);
    expect(keys).toContain("card.warn.paperEstimate");
    expect(keys).not.toContain("card.check");
  });

  it("show the slippage of the limits in effect when the card opened", async () => {
    const test = await startTestEngine();
    const changes = { slippageRegistryBps: bpsSchema.parse(80) };
    expectOk(await test.engine.handlers["limit/set"](testCall({ agent: testAgent, changes })));
    await test.clock.advance(looseningWaitMs);
    const view = expectOk(
      await test.engine.handlers["intent/propose"](testCall(testSwap(), testCallers.mcp)),
    );
    const [card] = await test.stores.intents.cards(view.intent, live);
    const ref = { intent: view.intent, card: present(card).id };
    const showing = present(await showingsOf(test).opened(ref, live));
    const route = showing.card.lines.find((line) => line.key === "card.route");
    expect(route?.values).toMatchObject({ slippage: { type: "percent", bps: 80 } });
  });

  it("show the slippage a request asked for in place of the limit's", async () => {
    const test = await startTestEngine();
    const asked = { ...testSwap(), maxSlippageBps: bpsSchema.parse(20) };
    const view = expectOk(
      await test.engine.handlers["intent/propose"](testCall(asked, testCallers.mcp)),
    );
    const [card] = await test.stores.intents.cards(view.intent, live);
    const ref = { intent: view.intent, card: present(card).id };
    const showing = present(await showingsOf(test).opened(ref, live));
    const route = showing.card.lines.find((line) => line.key === "card.route");
    expect(route?.values).toMatchObject({ slippage: { type: "percent", bps: 20 } });
  });

  it("say why auto mode asks, naming an MCP proposal's client by its token's label", async () => {
    const shown = await proposed({ agent: { approvalMode: "auto" } });
    await shown.test.stores.access.addToken(
      {
        id: idSchema("tok").parse(testCallers.mcp.credential),
        label: "Claude Code",
        kind: "mcp",
        scopes: ["read", "propose"],
        secretHash: sha256Hex("bnt_test"),
        createdAtMs: testNowMs,
      },
      live,
    );
    const ref = { intent: shown.intent, card: shown.card.id };
    const showing = present(await showingsOf(shown.test).opened(ref, live));
    expect(showing.card.lines.slice(-3)).toStrictEqual([
      {
        key: "card.warn.autoAsks",
        values: {
          why: {
            type: "line",
            line: {
              key: "autoAsks.mcp",
              values: { client: { type: "text", text: "Claude Code" } },
            },
          },
        },
      },
      expect.objectContaining({ key: "card.reason" }),
      expect.objectContaining({ key: "card.expiry" }),
    ]);
  });

  it.each<[string, EngineCaller, string]>([
    [
      "a console device it has no label for",
      { ...testCallers.cli, credential: device, client: { kind: "console", version: "test" } },
      device,
    ],
    ["a client token it has no label for", testCallers.cli, testCallers.cli.credential],
  ])("say auto mode asks a proposal from %s, naming who made it", async (_from, caller, client) => {
    const test = await startTestEngine({ agent: { approvalMode: "auto" } });
    const view = expectOk(
      await test.engine.handlers["intent/propose"](testCall(testSwap(), caller)),
    );
    const [card] = await test.stores.intents.cards(view.intent, live);
    const ref = { intent: view.intent, card: present(card).id };
    const lines = present(await showingsOf(test).opened(ref, live)).card.lines;
    expect(lines.find((line) => line.key === "card.warn.autoAsks")?.values).toStrictEqual({
      why: {
        type: "line",
        line: { key: "autoAsks.mcp", values: { client: { type: "text", text: client } } },
      },
    });
  });

  it("show no auto mode line once the agent is in manual mode", async () => {
    const shown = await proposed({ agent: { approvalMode: "auto" } });
    const manual = { agent: testAgent, mode: "manual" } as const;
    expectOk(await shown.test.engine.handlers["approval/set"](testCall(manual)));

    const ref = { intent: shown.intent, card: shown.card.id };
    const showing = present(await showingsOf(shown.test).opened(ref, live));

    expect(shown.card.autoAsk).toBe("mcp");
    expect(showing.card.lines.map((line) => line.key)).not.toContain("card.warn.autoAsks");
  });

  it("say binference is locked only while it is", async () => {
    const test = await startTestEngine({
      agent: { mode: "live", approvalMode: "auto" },
      isLocked: () => true,
    });
    const caller = testCallers.runtime;
    const view = expectOk(
      await test.engine.handlers["intent/propose"](testCall(testSwap(), caller)),
    );
    const [card] = await test.stores.intents.cards(view.intent, live);
    const ref = { intent: view.intent, card: present(card).id };

    const locked = await showingsOf(test, { isLocked: () => true }).opened(ref, live);
    const unlocked = await showingsOf(test, { isLocked: () => false }).opened(ref, live);

    expect(present(card).autoAsk).toBe("locked");
    const keysOf = (shown: typeof locked) => present(shown).card.lines.map((line) => line.key);
    expect(keysOf(locked)).toContain("card.warn.autoAsks");
    expect(keysOf(unlocked)).not.toContain("card.warn.autoAsks");
  });

  it("say why auto mode asks the agent's own proposal after outside content", async () => {
    const test = await startTestEngine({ agent: { approvalMode: "auto" } });
    const caller = { ...testCallers.runtime, turn: { hasOutsideContent: true } };
    const view = expectOk(
      await test.engine.handlers["intent/propose"](testCall(testSwap(), caller)),
    );
    const [card] = await test.stores.intents.cards(view.intent, live);
    const ref = { intent: view.intent, card: present(card).id };
    const lines = present(await showingsOf(test).opened(ref, live)).card.lines;
    expect(lines.find((line) => line.key === "card.warn.autoAsks")?.values).toStrictEqual({
      why: { type: "line", line: { key: "autoAsks.outside", values: {} } },
    });
  });

  it("say on a live agent's first card that it trades real money", async () => {
    const shown = await proposed({ agent: { mode: "live" } });
    const ref = { intent: shown.intent, card: shown.card.id };
    const showing = present(await showingsOf(shown.test).opened(ref, live));
    const keys = showing.card.lines.map((line) => line.key);
    expect(keys).toContain("card.warn.firstLive");
    expect(keys).not.toContain("card.warn.paper");
  });

  it("draw nothing once the card closed, for an unknown version, or without a reference", async () => {
    const shown = await proposed();
    const showings = showingsOf(shown.test);
    const unknownCard = "crd_0190f1c2-3a4b-7c5d-8e6f-000000000009" as Id<"crd">;
    const unknownIntent = "int_0190f1c2-3a4b-7c5d-8e6f-000000000009" as Id<"int">;
    expect(await showings.opened({ intent: shown.intent, card: unknownCard }, live)).toBe(
      undefined,
    );
    expect(await showings.opened({ intent: unknownIntent, card: shown.card.id }, live)).toBe(
      undefined,
    );
    const { intents } = shown.test.stores;
    const withoutRefs: IntentStore = {
      ...intents,
      cards: async (id, call) =>
        (await intents.cards(id, call)).map(({ callbackRef: _ref, ...card }) => card),
    };
    const ref = { intent: shown.intent, card: shown.card.id };
    expect(await showingsOf(shown.test, { intents: withoutRefs }).opened(ref, live)).toBe(
      undefined,
    );
    await answer(shown, "confirm");
    expect(await showings.opened(ref, live)).toBe(undefined);
    const settledWithout = await showingsOf(shown.test, { intents: withoutRefs }).settled(
      shown.intent,
      live,
    );
    expect(settledWithout).toBe(undefined);
  });

  it("list the cards that wait for the owner, oldest first, until each is answered", async () => {
    const first = await proposed();
    const { test } = first;
    const second = expectOk(
      await test.engine.handlers["intent/propose"](testCall(testSwap(), testCallers.mcp)),
    );
    const waitingRefs = async () =>
      (await showingsOf(test).waiting(live)).map((showing) => [
        showing.intent,
        showing.callbackRef,
      ]);
    const [secondCard] = await test.stores.intents.cards(second.intent, live);
    expect(await waitingRefs()).toStrictEqual([
      [first.intent, first.card.callbackRef],
      [second.intent, present(secondCard).callbackRef],
    ]);
    await answer(first, "deny");
    expect(await waitingRefs()).toStrictEqual([[second.intent, expect.any(String)]]);
  });

  it("list at most twenty waiting cards", async () => {
    const shown = await proposed();
    const proposals = Array.from({ length: maxWaitingCards }, async () =>
      shown.test.engine.handlers["intent/propose"](testCall(testSwap(), testCallers.mcp)),
    );
    await Promise.all(proposals);
    expect(await showingsOf(shown.test).waiting(live)).toHaveLength(maxWaitingCards);
  });

  it("fault when the intent's agent is not stored, and settle with the receipt alone", async () => {
    const shown = await proposed();
    const { agents } = shown.test.stores;
    const lost: AgentStore = { ...agents, get: async () => Promise.resolve(undefined) };
    const ref = { intent: shown.intent, card: shown.card.id };
    const showings = showingsOf(shown.test, { agents: lost });
    await expect(showings.opened(ref, live)).rejects.toMatchObject({
      code: "engine.agent_missing",
    });
    await answer(shown, "deny");
    expect(await showings.settled(shown.intent, live)).toMatchObject({
      closing: { outcome: "denied" },
    });
    expect(await showings.summary(shown.intent, live)).toBeUndefined();
  });

  it("settle without drawing the card, so a reader of receipts pays nothing for a summary", async () => {
    const shown = await proposed();
    const kept = await summaryOf(shown);
    await answer(shown, "deny");
    const { agents } = shown.test.stores;
    const reads: string[] = [];
    const counted: AgentStore = {
      ...agents,
      get: async (id, call) => {
        reads.push("agents.get");
        return agents.get(id, call);
      },
    };
    const showings = showingsOf(shown.test, { agents: counted });
    const settling = await showings.settled(shown.intent, live);
    expect([settling?.closing.outcome, settling?.summary, reads]).toStrictEqual([
      "denied",
      undefined,
      [],
    ]);
    expect(await showings.summary(shown.intent, live)).toStrictEqual(kept);
    expect(reads).toContain("agents.get");
  });

  it("settle a confirmed paper intent with its fill, once it recorded the fill", async () => {
    const confirmed = await proposed();
    expect(await showingsOf(confirmed.test).settled(confirmed.intent, live)).toBe(undefined);
    const summary = await summaryOf(confirmed);
    await answer(confirmed, "confirm");
    expect(await showingsOf(confirmed.test).settled(confirmed.intent, live)).toStrictEqual({
      ref: confirmed.card.callbackRef,
      closing: {
        outcome: "confirmed",
        answeredBy: { surface: "telegram", by: "tg:1" },
        atMs: testNowMs,
      },
      paper: {
        fill: {
          amountIn: { asset: testCoin, base: 1_000_000n },
          amountOut: { asset: testToken, base: 2_000_000n },
        },
        assets: {
          [testCoin]: { symbol: "FAKE", name: "Fake", decimals: 18, verified: true },
          [testToken]: { symbol: "TKN", name: "Token", decimals: 6, verified: true },
        },
      },
    });
    expect(await showingsOf(confirmed.test).summary(confirmed.intent, live)).toStrictEqual(summary);
    const { intents } = confirmed.test.stores;
    const beforeFill: IntentStore = {
      ...intents,
      events: async (id, call) =>
        (await intents.events(id, call)).filter((event) => event.toState !== "paper_filled"),
    };
    const waiting = showingsOf(confirmed.test, { intents: beforeFill });
    expect(await waiting.settled(confirmed.intent, live)).toBe(undefined);
    expect(await waiting.summary(confirmed.intent, live)).toStrictEqual(summary);
  });

  it("settle a confirmed paper sale its holding no longer covers with why, never sending", async () => {
    const test = await startTestEngine();
    const spendMost = testSwap({ amount: { base: 6n * 10n ** 17n } });
    const opened = async (): Promise<Shown> => {
      const view = expectOk(
        await test.engine.handlers["intent/propose"](testCall(spendMost, testCallers.mcp)),
      );
      const [card] = await test.stores.intents.cards(view.intent, live);
      return { test, intent: view.intent, card: present(card) };
    };
    const first = await opened();
    const second = await opened();
    await answer(first, "confirm");
    await answer(second, "confirm");
    const settling = await showingsOf(test).settled(second.intent, live);
    expect((await recordOf(second)).state).toBe("failed_check");
    expect([settling?.closing.outcome, settling?.paper, settling?.live]).toStrictEqual([
      "confirmed",
      undefined,
      {
        outcome: {
          kind: "refused",
          reason: "nothing_to_sell",
          values: { wallet: { type: "text", text: testWallet } },
        },
        assets: {},
      },
    ]);
  });

  it("settle a denied or expired version, and a live one confirmed, with the closing", async () => {
    const denied = await proposed();
    const summary = await summaryOf(denied);
    await answer(denied, "deny");
    expect(await showingsOf(denied.test).settled(denied.intent, live)).toStrictEqual({
      ref: denied.card.callbackRef,
      closing: {
        outcome: "denied",
        answeredBy: { surface: "telegram", by: "tg:1" },
        atMs: testNowMs,
      },
    });
    expect(await showingsOf(denied.test).summary(denied.intent, live)).toStrictEqual(summary);
    const late = await proposed();
    await late.test.clock.advance(60_000);
    await answer(late, "deny");
    expect(await showingsOf(late.test).settled(late.intent, live)).toMatchObject({
      closing: { outcome: "expired" },
    });
    const sent = await proposed({ agent: { mode: "live" } });
    await answer(sent, "confirm");
    const settling = await showingsOf(sent.test).settled(sent.intent, live);
    expect([settling?.closing.outcome, settling?.paper]).toStrictEqual(["confirmed", undefined]);
  });

  it("settle no version that a worse re-quote replaced, nor an unknown intent", async () => {
    const shown = await proposed({ venues: [worseAfterFirstQuote()] });
    await shown.test.clock.advance(11_000);
    await answer(shown, "confirm");
    expect(await showingsOf(shown.test).settled(shown.intent, live)).toBe(undefined);
    const unknownIntent = "int_0190f1c2-3a4b-7c5d-8e6f-000000000009" as Id<"int">;
    expect(await showingsOf(shown.test).settled(unknownIntent, live)).toBe(undefined);
    const open = await proposed();
    const summaries = [
      showingsOf(shown.test).summary(shown.intent, live),
      showingsOf(shown.test).summary(unknownIntent, live),
      showingsOf(open.test).summary(open.intent, live),
    ];
    expect(await Promise.all(summaries)).toStrictEqual([undefined, undefined, undefined]);
  });

  it("read no facts for another kind of intent, or one without a quote", async () => {
    const shown = await proposed();
    const record = await recordOf(shown);
    const settings = present(await shown.test.stores.agents.get(record.agentId, live));
    const source = {
      card: shown.card,
      settings,
      isFirstLive: false,
      chains: testChains(),
      venues: { hasNoDeadline: () => false },
      client: "",
    };
    const { quote: _quote, ...unquoted } = record;
    expect(cardFactsOf({ ...source, record: unquoted })).toBe(undefined);
    const send = requestDocument.encode({
      kind: "send",
      agent: record.agentId,
      reason: "Pay the owner back",
      amount: { asset: testCoin, base: 1n },
      to: { name: "owner.bnb" },
    });
    expect(cardFactsOf({ ...source, record: { ...record, request: send } })).toBe(undefined);
    const { simulation: _simulation, ...unsimulated } = record;
    const quote = quoteDocument.decode(present(record.quote));
    const routeless = { ...unsimulated, quote: quoteDocument.encode({ ...quote, route: [] }) };
    const facts = present(cardFactsOf({ ...source, record: routeless }));
    expect([facts.route, facts.check]).toStrictEqual([undefined, undefined]);
    expect(cardFactsOf({ ...source, record: { ...unquoted, kind: "rescue" } })).toBe(undefined);
    expect(cardFactsOf({ ...source, record: { ...unquoted, kind: "unfreeze" } })).toBe(undefined);
  });

  it("read no tax for an intent the risk step left no report on", async () => {
    const shown = await proposed();
    const { risk: _risk, ...unassessed } = await recordOf(shown);
    const settings = present(await shown.test.stores.agents.get(unassessed.agentId, live));
    const source = {
      card: shown.card,
      settings,
      isFirstLive: false,
      chains: testChains(),
      venues: { hasNoDeadline: () => false },
      client: "",
    };
    const facts = present(cardFactsOf({ ...source, record: unassessed }));
    expect(facts.warnings.taxBps).toBe(undefined);
  });
});
