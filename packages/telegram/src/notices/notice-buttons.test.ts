import { accountRefParts, accountRefSchema } from "@binference/chain";
import { err, idSchema, ok, type Result } from "@binference/core";
import { createManualClock, createMemoryLogger } from "@binference/core/testing";
import { noticeRecordOf } from "@binference/engine/notices";
import type { Notice, OwnerChatHandlers } from "@binference/engine/surfaces";
import {
  createMemoryAgentStore,
  createMemoryCardCopyStore,
  createMemoryNoticeStore,
  createMemoryOwnerStore,
  testAgent,
  testAgentDraft,
} from "@binference/engine/testing";
import { type MessageLocale, messages } from "@binference/i18n";
import { protocolIdSchema, type ResultOf } from "@binference/protocol";
import { Api } from "grammy";
import { describe, expect, it } from "vitest";
import { startCommandBot, testChains } from "../commands/test-command-bot.js";
import { fakeBotToken } from "../testing/fake-bot-api.js";
import type { FakeMessage } from "../testing/fake-chat.js";
import { ownerId, strangerId } from "../testing/update-fixtures.js";
import { createNoticeOutbox } from "./create-notice-outbox.js";

const live = { signal: new AbortController().signal };
const nowMs = Date.UTC(2026, 9, 11, 9, 30, 0);
const agent = protocolIdSchema("agent").parse(testAgent);
// The rescue addresses a change may set, A and then B.
const rescueAddress = accountRefSchema.parse("fake:1:0x9F3c7e0aB51d2C6f4E8a9b0c1D2e3F4a5B6c41aB");
const otherRescueAddress = accountRefSchema.parse(
  "fake:1:0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
);
const status: ResultOf<"engine/status"> = {
  state: "ready",
  version: "2026.11.0",
  protocol: 1,
  frozen: false,
  agents: [{ id: agent, mode: "live", frozen: false }],
  health: [],
};

// The notice of a new rescue address, which names its address part as the engine writes it.
function rescueNoticeOf(address: typeof rescueAddress): Notice {
  return {
    key: "notice.rescueAddress",
    values: { address: accountRefParts(address).address },
    times: { when: nowMs },
  };
}

const rescueNotice = rescueNoticeOf(rescueAddress);
const limitNotice: Notice = {
  key: "notice.limitChange",
  agent: testAgent,
  values: { surface: "cli", limit: "perTradeUsdMicros", pending: "yes" },
  times: { when: nowMs },
};
const sendLevelNotice: Notice = {
  key: "notice.sendLevel",
  agent: testAgent,
  values: { from: "3", to: "1", pending: "yes" },
  times: { when: nowMs },
};

/** An engine whose changes wait until the owner's chat cancels them, and what the chat ran. */
function waitingEngine(refusal?: "agent.archived") {
  const ran: unknown[] = [];
  const waits: { rescue?: typeof rescueAddress; limits: boolean; sendLevel: boolean } = {
    rescue: rescueAddress,
    limits: true,
    sendLevel: true,
  };
  const answer = <T>(value: T): Promise<Result<T, "agent.archived">> =>
    Promise.resolve(refusal === undefined ? ok(value) : err(refusal));
  const handlers: OwnerChatHandlers = {
    "safety/status": async () => {
      const pending = waits.rescue === undefined ? {} : { pendingRescueAddress: waits.rescue };
      return Promise.resolve(ok({ frozen: false, ...pending }));
    },
    "safety/cancelRescueChange": async () => {
      ran.push("safety/cancelRescueChange");
      delete waits.rescue;
      return answer({});
    },
    "limit/get": async ({ args }) => {
      const pending = { effectiveAt: nowMs, changes: { perTradeUsdMicros: 1n } };
      const limits = { agent: args.agent, changedAt: 1, ...(waits.limits ? { pending } : {}) };
      return Promise.resolve(ok(limits as unknown as ResultOf<"limit/get">));
    },
    "limit/cancelPending": async ({ args }) => {
      ran.push(["limit/cancelPending", args]);
      waits.limits = false;
      return answer({ agent: args.agent } as unknown as ResultOf<"limit/cancelPending">);
    },
    "sendLevel/get": async () =>
      Promise.resolve(
        ok(
          waits.sendLevel ? { level: 3, pending: { level: 1, effectiveAt: nowMs } } : { level: 3 },
        ),
      ),
    "sendLevel/cancelPending": async ({ args }) => {
      ran.push(["sendLevel/cancelPending", args]);
      waits.sendLevel = false;
      return answer({ level: 3 });
    },
    "engine/status": async () => Promise.resolve(ok(status)),
    "wallet/list": async () => Promise.resolve(ok({ items: [] })),
  };
  return { handlers, ran, waits };
}

// Two agents: `alpha`, which the chat picks, and `beta`, the one the outbox's notices are about.
const alpha = protocolIdSchema("agent").parse("agt_0190f1c2-3a4b-7c5d-8e6f-0000000000a2");
const beta = agent;

/** An engine with two agents, each with a wallet of its own. */
function twoAgentHandlers(): OwnerChatHandlers {
  const agents = [
    { id: alpha, name: "alpha" },
    { id: beta, name: "beta" },
  ];
  const twoStatus = { ...status, agents: agents.map(({ id }) => ({ ...status.agents[0], id })) };
  const items = agents.map(({ id, name }) => ({ agent: id, name, mode: "live", locale: "en" }));
  return {
    "engine/status": async () => Promise.resolve(ok(twoStatus as ResultOf<"engine/status">)),
    "agent/list": async () => Promise.resolve(ok({ items } as unknown as ResultOf<"agent/list">)),
    "wallet/list": async ({ args }) => {
      const label = args.agent === beta ? "Beta wallet" : "Alpha wallet";
      const wallet = idSchema("wal").parse("wal_0190f1c2-3a4b-7c5d-8e6f-0000000000b1");
      const address = accountRefSchema.parse(`fake:1:0x${args.agent === beta ? "b" : "a"}1`);
      const view = { wallet, agent: args.agent, address, label, createdAt: 1 };
      return Promise.resolve(ok({ items: [view] } as unknown as ResultOf<"wallet/list">));
    },
  };
}

/** The owner's bot with its fast commands and the notice outbox on one synthetic Bot API. */
async function noticeBot(handlers: OwnerChatHandlers, locale: MessageLocale = "en") {
  const bot = await startCommandBot(handlers, { locale });
  const owners = createMemoryOwnerStore();
  await owners.bind({ userId: ownerId, pairedAtMs: 1 }, live);
  const agents = createMemoryAgentStore();
  await agents.create(testAgentDraft(), live);
  const notices = createMemoryNoticeStore({ agents });
  const outbox = createNoticeOutbox({
    api: new Api(fakeBotToken, { fetch: bot.botApi.fetch }),
    owners,
    notices,
    agents,
    copies: createMemoryCardCopyStore(),
    chains: testChains(),
    display: () => ({ locale, timeZone: "UTC" }),
    clock: createManualClock(nowMs),
    logger: createMemoryLogger({ subsystem: "telegram" }),
  });
  let stored = 0;
  // Sends a notice from the outbox and answers its message as the owner reads it.
  const show = async (notice: Notice): Promise<FakeMessage> => {
    stored += 1;
    const id = idSchema("ntc").parse(
      `ntc_0190f1c2-3a4b-7c5d-8e6f-${String(stored).padStart(12, "0")}`,
    );
    await notices.record(noticeRecordOf(notice, { id, atMs: nowMs, surfaces: ["telegram"] }), live);
    await outbox.send(live);
    const shown = bot.botApi.messages().at(-1);
    expect(shown).toBeDefined();
    return shown ?? { chatId: 0, messageId: 0, text: "", entities: [], buttons: [] };
  };
  const press = async (message: FakeMessage, from = ownerId): Promise<void> => {
    const [button] = message.buttons.flat();
    const data = button?.data ?? "";
    await bot.receive(
      bot.botApi.press({ from, chatId: ownerId, data, messageId: message.messageId }),
    );
  };
  // The message as the chat keeps it now, after any edit.
  const now = (message: FakeMessage) =>
    bot.botApi.messages().find((each) => each.messageId === message.messageId);
  return { bot, show, press, now };
}

describe("a notice's buttons in Telegram", () => {
  it("cancels a new rescue address at the owner's tap, then answers and removes the button", async () => {
    const engine = waitingEngine();
    const test = await noticeBot(engine.handlers);
    const shown = await test.show(rescueNotice);
    expect(shown.buttons).toStrictEqual([
      [
        {
          text: "Cancel the change",
          data: "bnf1:p:r:0x9F3c7e0aB51d2C6f4E8a9b0c1D2e3F4a5B6c41aB",
          style: "danger",
        },
      ],
    ]);
    await test.press(shown);
    expect(engine.ran).toStrictEqual(["safety/cancelRescueChange"]);
    expect(test.bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([undefined]);
    expect(test.now(shown)?.buttons).toStrictEqual([]);
  });

  it("leaves a later rescue address waiting when the press names an earlier one", async () => {
    const engine = waitingEngine();
    const test = await noticeBot(engine.handlers);
    const first = await test.show(rescueNotice);
    engine.waits.rescue = otherRescueAddress;
    await test.show(rescueNoticeOf(otherRescueAddress));
    await test.press(first);
    expect([engine.ran, engine.waits.rescue]).toStrictEqual([[], otherRescueAddress]);
    expect(test.bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([
      "A newer rescue address waits. This button cancels only the one its message named; /status shows the newer one.",
    ]);
    expect(test.now(first)?.buttons).toStrictEqual([]);
  });

  it("draws no cancel for a rescue address too long for a button's 64 bytes", async () => {
    const test = await noticeBot(waitingEngine().handlers);
    const tooLong = { ...rescueNotice, values: { address: "a".repeat(56) } };
    expect((await test.show(tooLong)).buttons).toStrictEqual([]);
    const longest = { ...rescueNotice, values: { address: "a".repeat(55) } };
    expect((await test.show(longest)).buttons).toHaveLength(1);
  });

  it("does nothing for a press from anyone but the owner", async () => {
    const engine = waitingEngine();
    const test = await noticeBot(engine.handlers);
    const shown = await test.show(rescueNotice);
    await test.press(shown, strangerId);
    expect([engine.ran, test.bot.botApi.answers()]).toStrictEqual([[], []]);
    expect(test.now(shown)?.buttons).toHaveLength(1);
  });

  it("says nothing waits for a press after the change was cancelled, and removes the button", async () => {
    const engine = waitingEngine();
    const test = await noticeBot(engine.handlers);
    const shown = await test.show(rescueNotice);
    delete engine.waits.rescue;
    await test.press(shown);
    expect(engine.ran).toStrictEqual([]);
    expect(test.bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([
      "Nothing waits to be cancelled: the change was cancelled already, or it took effect.",
    ]);
    expect(test.now(shown)?.buttons).toStrictEqual([]);
  });

  it("answers a refusal with its error message, and removes the button", async () => {
    const engine = waitingEngine("agent.archived");
    const test = await noticeBot(engine.handlers);
    const shown = await test.show(limitNotice);
    await test.press(shown);
    expect(test.bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([
      "This agent is archived. Create a new agent, or pick another one.",
    ]);
    expect(test.now(shown)?.buttons).toStrictEqual([]);
  });

  it("cancels the looser limits and the looser send level of the agent the notice names", async () => {
    const engine = waitingEngine();
    const test = await noticeBot(engine.handlers);
    const limits = await test.show(limitNotice);
    const level = await test.show(sendLevelNotice);
    expect([limits.buttons, level.buttons]).toStrictEqual([
      [[{ text: "Cancel looser limits", data: `bnf1:p:l:${agent}:mv3mgvk0`, style: "danger" }]],
      [[{ text: "Cancel the change", data: `bnf1:p:s:${agent}:mv3mgvk0`, style: "danger" }]],
    ]);
    await test.press(limits);
    await test.press(level);
    expect(engine.ran).toStrictEqual([
      ["limit/cancelPending", { agent }],
      ["sendLevel/cancelPending", { agent }],
    ]);
  });

  it("cancels nothing when another change waits than the one the notice announced", async () => {
    const engine = waitingEngine();
    const test = await noticeBot(engine.handlers);
    const earlier = { times: { when: nowMs - 1 } };
    const limits = await test.show({ ...limitNotice, ...earlier });
    const level = await test.show({ ...sendLevelNotice, ...earlier });
    await test.press(limits);
    await test.press(level);
    expect(engine.ran).toStrictEqual([]);
    expect(test.bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([
      "Other looser limits wait. This button cancels only the ones its message showed; /limits shows them.",
      "Another send level change waits. This button cancels only the one its message showed.",
    ]);
  });

  it("gives a change made now, which nothing can cancel, no button", async () => {
    const test = await noticeBot(waitingEngine().handlers);
    const now = { ...limitNotice, values: { ...limitNotice.values, pending: "no" } };
    const shown = await test.show(now);
    expect(shown.buttons).toStrictEqual([]);
  });

  it("shows the deposit address of a low balance at a tap, and keeps the button", async () => {
    const test = await noticeBot(waitingEngine().handlers);
    const shown = await test.show({
      key: "notice.lowGas",
      agent: testAgent,
      values: { wallet: "Main", balance: "0.0005 FAKE" },
    });
    expect(shown.buttons).toStrictEqual([
      [{ text: "Deposit address", data: `bnf1:g:wallet:${agent}` }],
    ]);
    await test.press(shown);
    expect(test.bot.texts().at(-1)).toBe("This agent has no wallet yet.");
    expect(test.bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([undefined]);
    expect(test.now(shown)?.buttons).toHaveLength(1);
  });

  it("opens /skills from a skill's notice", async () => {
    const test = await noticeBot(waitingEngine().handlers);
    const shown = await test.show({
      key: "notice.skillHeld",
      agent: testAgent,
      values: { agent: "main", name: "dip-buyer" },
    });
    expect(shown.buttons).toStrictEqual([
      [{ text: "Review", data: `bnf1:g:skills:${agent}`, style: "primary" }],
    ]);
  });

  it("shows the wallet of the agent a low balance is about, not the one the chat talks to", async () => {
    const test = await noticeBot(twoAgentHandlers());
    await test.bot.send("/use alpha");
    const shown = await test.show({
      key: "notice.lowGas",
      agent: beta,
      values: { wallet: "Main", balance: "0.0005 FAKE" },
    });
    await test.press(shown);
    expect(test.bot.texts().at(-1)?.split("\n")[0]).toBe("Beta wallet · agent wallet");
    expect(test.bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([undefined]);
  });

  it("puts the buttons on the last message of a notice that splits, under the words they act on", async () => {
    const test = await noticeBot(waitingEngine().handlers);
    const long = {
      ...rescueNotice,
      after: [{ key: "alert.woke", values: { agent: "a".repeat(5_000) } }],
    };
    await test.show(long);
    const sent = test.bot.botApi.messages();
    expect(sent.map((message) => message.buttons.flat().length)).toStrictEqual([0, 0, 1]);
  });

  it("labels its buttons, and answers a press, in the owner's language", async () => {
    const engine = waitingEngine();
    const test = await noticeBot(engine.handlers, "zh");
    const shown = await test.show(rescueNotice);
    delete engine.waits.rescue;
    await test.press(shown);
    expect([shown.buttons.flat()[0]?.text, test.bot.botApi.answers()[0]?.text]).toStrictEqual([
      messages.zh["telegram.notice.cancelChange"],
      messages.zh["telegram.notice.nothingWaits"],
    ]);
  });
});
