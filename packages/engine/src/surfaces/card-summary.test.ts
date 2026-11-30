import { BinferenceError } from "@binference/core";
import { createMemoryLogger } from "@binference/core/testing";
import { describe, expect, it } from "vitest";
import { expectOk, testSwap } from "../intents/test-intents.js";
import { startTestEngine, testCall, testCallers, testChains } from "../operations/test-engine.js";
import type { AgentStore } from "../ports.js";
import { type CardSummaryReads, cardSummaryOf } from "./card-summary.js";
import { drawStoredCard } from "./draw-stored-card.js";
import { present } from "./test-venues.js";

const live = { signal: new AbortController().signal };

// A swap card the owner cancelled, and what drawing its summary reads.
async function cancelledSwap() {
  const test = await startTestEngine();
  const view = expectOk(
    await test.engine.handlers["intent/propose"](testCall(testSwap(), testCallers.mcp)),
  );
  const answeredBy = { surface: "telegram", by: "tg:1" } as const;
  const answer = { intent: view.intent, decision: "deny", cardVersion: 1, answeredBy } as const;
  expectOk(await test.engine.answer(answer, live));
  const [card] = await test.stores.intents.cards(view.intent, live);
  const record = present(await test.stores.intents.get(view.intent, live));
  const logger = createMemoryLogger({ subsystem: "engine" });
  const reads: CardSummaryReads = {
    ...test.stores,
    chains: testChains(),
    venues: { hasNoDeadline: () => false },
    logger,
  };
  return { reads, logger, record, card: present(card) };
}

function agentsThat(get: AgentStore["get"], agents: AgentStore): AgentStore {
  return { ...agents, get };
}

describe("a closed card's summary", () => {
  it("keeps the card's header as a receipt names it, and its action line, with their assets", async () => {
    const { reads, record, card } = await cancelledSwap();
    const summary = present(await cardSummaryOf(reads, { record, card }, live));
    const drawn = present(await drawStoredCard(reads, { record, card }, live));
    const [header, action] = drawn.card.lines;
    expect(summary.lines).toStrictEqual([
      { key: "card.header.done", values: present(header).values },
      action,
    ]);
    expect(Object.keys(summary.assets)).toHaveLength(2);
  });

  it("gives none for an intent the engine draws no card for", async () => {
    const { reads, record, card } = await cancelledSwap();
    const { quote: _quote, ...unquoted } = record;
    expect(await cardSummaryOf(reads, { record: unquoted, card }, live)).toBe(undefined);
  });

  it("gives none for a card it can no longer draw, and logs why by its code", async () => {
    const { reads, logger, record, card } = await cancelledSwap();
    const lost = agentsThat(async () => Promise.resolve(undefined), reads.agents);
    const failing = agentsThat(async () => Promise.reject(new Error("disk")), reads.agents);
    expect(await cardSummaryOf({ ...reads, agents: lost }, { record, card }, live)).toBe(undefined);
    expect(await cardSummaryOf({ ...reads, agents: failing }, { record, card }, live)).toBe(
      undefined,
    );
    expect(logger.records()).toStrictEqual([
      {
        level: "warn",
        subsystem: "engine",
        event: "card.summary_undrawn",
        fields: { intentId: record.id, errorCode: "engine.agent_missing" },
      },
      {
        level: "warn",
        subsystem: "engine",
        event: "card.summary_undrawn",
        fields: { intentId: record.id, errorCode: "unexpected" },
      },
    ]);
  });

  it("rejects with a lost lease and with a stopped call, and logs neither", async () => {
    const { reads, logger, record, card } = await cancelledSwap();
    const leaseLost = new BinferenceError({ code: "store.lease_lost", message: "Lease lost." });
    const fenced = agentsThat(async () => Promise.reject(leaseLost), reads.agents);
    await expect(
      cardSummaryOf({ ...reads, agents: fenced }, { record, card }, live),
    ).rejects.toMatchObject({ code: "store.lease_lost" });
    const stop = new AbortController();
    const stopping = agentsThat(async () => {
      stop.abort(new Error("stopped"));
      return Promise.reject(new Error("aborted read"));
    }, reads.agents);
    await expect(
      cardSummaryOf({ ...reads, agents: stopping }, { record, card }, { signal: stop.signal }),
    ).rejects.toThrow("stopped");
    expect(logger.records()).toStrictEqual([]);
  });
});
