import { BinferenceError, type Id, idSchema } from "@binference/core";
import { createManualClock, createMemoryLogger } from "@binference/core/testing";
import { type NoticeStore, noticeRecordOf } from "@binference/engine/notices";
import { type CardCopyStore, type Notice, noticeText } from "@binference/engine/surfaces";
import {
  createMemoryAgentStore,
  createMemoryAgentTopicStore,
  createMemoryCardCopyStore,
  createMemoryNoticeStore,
  createMemoryOwnerStore,
  testAgent,
  testAgentDraft,
} from "@binference/engine/testing";
import { createFormatter, type MessageLocale, messages } from "@binference/i18n";
import { parseMessage } from "@binference/i18n/check";
import { Api } from "grammy";
import { describe, expect, it } from "vitest";
import { testChains } from "../commands/test-command-bot.js";
import { createFakeBotApi, fakeBotToken } from "../testing/fake-bot-api.js";
import { ownerId } from "../testing/update-fixtures.js";
import { createNoticeOutbox } from "./create-notice-outbox.js";

const live = { signal: new AbortController().signal };
const nowMs = Date.UTC(2026, 9, 11, 9, 30, 0);
const locked: Notice = { key: "notice.locked", values: {} };
const frozen: Notice = {
  key: "notice.frozen",
  agent: testAgent,
  values: { agent: "main", surface: "cli" },
};
// What a reader sees: each command of the words in code, without its backticks.
const lockedText = `${String.fromCodePoint(0x1f534)} binference restarted and is locked. Run binference unlock.`;
const frozenText = `${String.fromCodePoint(0x1f534)} main is frozen from the CLI. Unfreeze on the Safety screen of the console or the Mini App, or with binference unfreeze in the terminal.`;
const intent = idSchema("int").parse("int_0190f1c2-3a4b-7c5d-8e6f-00000000000a");
const aboutCard: Notice = { key: "notice.feeAboveCap", intent, values: {} };
const aboutCardText = `${String.fromCodePoint(0x26a0, 0xfe0f)} A trade waited because the network fee was above your cap, and its confirmation ran out. Confirm it again on its new card, or cancel it.`;

const engineStopped = new BinferenceError({ code: "test.stopped", message: "The engine stopped." });

// A store the engine stops in front of once Telegram took a message, before the send is stored.
function stoppingBeforeSentIsStored(store: NoticeStore): NoticeStore {
  return {
    ...store,
    move: async (move, call) => {
      if (move.to === "sent") {
        throw engineStopped;
      }
      return store.move(move, call);
    },
  };
}

// The id of the n-th notice a test stores.
function noticeId(n: number): Id<"ntc"> {
  return idSchema("ntc").parse(`ntc_0190f1c2-3a4b-7c5d-8e6f-${String(n).padStart(12, "0")}`);
}

interface SetUpOptions {
  readonly isPaired?: boolean;
  readonly store?: (store: NoticeStore) => NoticeStore;
  /** Whether the bot has topics on at BotFather, and `telegram.topicsPerAgent` is on. */
  readonly topics?: { readonly bot: boolean; readonly config: boolean };
  /** Wraps the card copies, as a test of a read that fails does. */
  readonly copies?: (store: CardCopyStore) => Pick<CardCopyStore, "ofIntent">;
}

async function setUp(options: SetUpOptions = {}) {
  const botApi = createFakeBotApi({ hasTopics: options.topics?.bot ?? false });
  const owners = createMemoryOwnerStore();
  if (options.isPaired !== false) {
    await owners.bind({ userId: ownerId, pairedAtMs: 1 }, live);
  }
  const agents = createMemoryAgentStore();
  await agents.create(testAgentDraft(), live);
  const store = createMemoryNoticeStore({ agents });
  const clock = createManualClock(nowMs);
  const logger = createMemoryLogger({ subsystem: "telegram" });
  const owner: { locale: MessageLocale } = { locale: "en" };
  const topicStore = createMemoryAgentTopicStore();
  const topics = { isOn: () => options.topics?.config ?? false, store: topicStore };
  const copies = createMemoryCardCopyStore();
  const outboxOn = (notices: NoticeStore) =>
    createNoticeOutbox({
      api: new Api(fakeBotToken, { fetch: botApi.fetch }),
      owners,
      notices,
      agents,
      topics,
      copies: options.copies?.(copies) ?? copies,
      chains: testChains(),
      display: () => ({ locale: owner.locale, timeZone: "UTC" }),
      clock,
      logger,
    });
  let stored = 0;
  const record = async (notice: Notice): Promise<void> => {
    stored += 1;
    const id = idSchema("ntc").parse(
      `ntc_0190f1c2-3a4b-7c5d-8e6f-${String(stored).padStart(12, "0")}`,
    );
    await store.record(
      noticeRecordOf(notice, { id, atMs: clock.now(), surfaces: ["telegram"] }),
      live,
    );
  };
  const outbox = outboxOn(options.store?.(store) ?? store);
  const delivered = async () =>
    (await store.list({ limit: 100 }, live)).map((notice) => notice.delivered.telegram);
  return {
    botApi,
    owners,
    store,
    clock,
    logger,
    owner,
    record,
    outbox,
    outboxOn,
    delivered,
    topicStore,
    copies,
  };
}

// The code entity Telegram makes over a command in a notice's text.
function code(text: string, command: string) {
  return { type: "code", offset: text.indexOf(command), length: command.length };
}

// The card message of `intent` in a chat, as the cards keep it once sent.
async function keepCard(
  copies: CardCopyStore,
  at: { readonly chatId: number; readonly messageId: number; readonly cardVersion: number },
): Promise<void> {
  const ref = `cardRef_${String(at.messageId).padStart(8, "0")}`;
  await copies.keep({ ref, intent, sentAtMs: nowMs, ...at }, live);
}

// Each argument a notice's English message names, such as `{agent}` or `{mode, select}`, set to
// its own name.
function valuesOf(key: string): Readonly<Record<string, string>> {
  const parsed = parseMessage(messages.en[key] ?? "");
  const signatures = parsed.ok ? parsed.value.arguments : [];
  const names = signatures.map((signature) => /^\{(\w+)/u.exec(signature)?.[1] ?? signature);
  return Object.fromEntries(names.map((name) => [name, name]));
}

const noticeKeys = Object.keys(messages.en).filter((key) => key.startsWith("notice."));

describe("the owner's notices from the outbox", () => {
  it("sends each waiting notice oldest first, its commands in code, and marks it sent", async () => {
    const test = await setUp();
    await test.record(locked);
    await test.record(frozen);
    await expect(test.outbox.send(live)).resolves.toStrictEqual({ kind: "done" });
    expect(test.botApi.sent()).toStrictEqual([
      { chatId: ownerId, text: lockedText },
      { chatId: ownerId, text: frozenText },
    ]);
    expect(test.botApi.messages().map((message) => message.entities)).toStrictEqual([
      [code(lockedText, "binference unlock")],
      [code(frozenText, "binference unfreeze")],
    ]);
    await expect(test.delivered()).resolves.toStrictEqual(["sent", "sent"]);
  });

  it("sends a notice Telegram cannot parse once more as plain text, and marks it sent", async () => {
    const test = await setUp();
    await test.record(locked);
    test.botApi.failNext("sendMessage", {
      status: 400,
      description: "Bad Request: can't parse entities: unexpected end tag",
    });
    await expect(test.outbox.send(live)).resolves.toStrictEqual({ kind: "done" });
    expect(test.botApi.sent()).toStrictEqual([{ chatId: ownerId, text: lockedText }]);
    expect(test.botApi.messages().map((message) => message.entities)).toStrictEqual([[]]);
    await expect(test.delivered()).resolves.toStrictEqual(["sent"]);
  });

  it("stops after the notice a pass runs through, so a later one waits for its own turn", async () => {
    const test = await setUp();
    await test.record(locked);
    await test.record(frozen);
    await expect(test.outbox.send({ ...live, through: noticeId(1) })).resolves.toStrictEqual({
      kind: "done",
    });
    expect(test.botApi.sent().map((sent) => sent.text)).toStrictEqual([lockedText]);
    await expect(test.delivered()).resolves.toStrictEqual(["sent", "queued"]);
  });

  it.each(["en", "zh"] as const)("draws every notice of the catalog in %s", async (locale) => {
    const test = await setUp();
    test.owner.locale = locale;
    await noticeKeys.reduce(async (previous, key) => {
      await previous;
      await test.record({ key, values: valuesOf(key) });
    }, Promise.resolve());
    await test.outbox.send(live);
    const display = {
      formatter: createFormatter({ locale, timeZone: "UTC" }),
      chains: testChains(),
    };
    const texts = test.botApi.sent().map((sent) => sent.text);
    // Each pair of backticks in the words shows its text in code, without them.
    expect(texts).toStrictEqual(
      noticeKeys.map((key) =>
        noticeText({ key, values: valuesOf(key) }, display).replaceAll("`", ""),
      ),
    );
    expect(texts.filter((text) => /[{}]/u.test(text))).toStrictEqual([]);
    expect(noticeKeys).toContain("notice.lowGas");
  });

  it("holds every notice until the owner pairs, then sends them oldest first", async () => {
    const test = await setUp({ isPaired: false });
    await test.record(locked);
    await test.record(frozen);
    await expect(test.outbox.send(live)).resolves.toStrictEqual({ kind: "noOwner" });
    expect(test.botApi.calls()).toStrictEqual([]);
    await test.owners.bind({ userId: ownerId, pairedAtMs: nowMs }, live);
    await test.outbox.send(live);
    expect(test.botApi.sent().map((sent) => sent.text)).toStrictEqual([lockedText, frozenText]);
  });

  it("waits the retry_after of a 429, holding the notices behind it", async () => {
    const test = await setUp();
    await test.record(locked);
    await test.record(frozen);
    test.botApi.failNext("sendMessage", {
      status: 429,
      description: "Too Many Requests",
      retryAfterS: 7,
    });
    await expect(test.outbox.send(live)).resolves.toStrictEqual({
      kind: "waiting",
      atMs: nowMs + 7_000,
    });
    await expect(test.delivered()).resolves.toStrictEqual(["queued", "queued"]);
    await expect(test.outbox.send(live)).resolves.toStrictEqual({
      kind: "waiting",
      atMs: nowMs + 7_000,
    });
    expect(test.botApi.sent()).toStrictEqual([]);
    await test.clock.advance(7_000);
    await test.outbox.send(live);
    expect(test.botApi.sent().map((sent) => sent.text)).toStrictEqual([lockedText, frozenText]);
  });

  it("keeps a notice while the owner blocks the bot, trying again after a longer wait each time", async () => {
    const test = await setUp();
    await test.record(locked);
    const blocked = { status: 403, description: "Forbidden: bot was blocked by the user" };
    test.botApi.failNext("sendMessage", blocked);
    test.botApi.failNext("sendMessage", blocked);
    const first = await test.outbox.send(live);
    await test.clock.advance(5_000);
    const second = await test.outbox.send(live);
    await test.clock.advance(25_000);
    await test.outbox.send(live);
    expect([first, second]).toStrictEqual([
      { kind: "waiting", atMs: nowMs + 5_000 },
      { kind: "waiting", atMs: nowMs + 30_000 },
    ]);
    expect(test.botApi.sent().map((sent) => sent.text)).toStrictEqual([lockedText]);
    expect(test.logger.records()).toContainEqual(
      expect.objectContaining({
        event: "telegram.notice_waits",
        fields: { errorCode: "telegram.api_refused" },
      }),
    );
  });

  it("keeps a notice whose connection never opened and sends it after the wait", async () => {
    const test = await setUp();
    await test.record(locked);
    test.botApi.failNext("sendMessage", "network");
    await expect(test.outbox.send(live)).resolves.toStrictEqual({
      kind: "waiting",
      atMs: nowMs + 5_000,
    });
    await test.clock.advance(5_000);
    await test.outbox.send(live);
    expect(test.botApi.sent().map((sent) => sent.text)).toStrictEqual([lockedText]);
  });

  it("never sends again a notice whose answer was lost, and goes on after the wait", async () => {
    const test = await setUp();
    await test.record(locked);
    await test.record(frozen);
    test.botApi.failNext("sendMessage", "lostAnswer");
    await expect(test.outbox.send(live)).resolves.toStrictEqual({
      kind: "waiting",
      atMs: nowMs + 5_000,
    });
    await test.clock.advance(5_000);
    await expect(test.outbox.send(live)).resolves.toStrictEqual({ kind: "done" });
    expect(test.botApi.sent().map((sent) => sent.text)).toStrictEqual([lockedText, frozenText]);
    await expect(test.delivered()).resolves.toStrictEqual(["unknown_after_send", "sent"]);
  });

  it("never sends twice when the engine stops between the send and its record", async () => {
    const test = await setUp({ store: stoppingBeforeSentIsStored });
    await test.record(locked);
    await expect(test.outbox.send(live)).rejects.toBe(engineStopped);
    const restarted = test.outboxOn(test.store);
    await expect(restarted.send(live)).resolves.toStrictEqual({ kind: "done" });
    expect(test.botApi.calls()).toStrictEqual([{ method: "sendMessage", chatId: ownerId }]);
    await expect(test.delivered()).resolves.toStrictEqual(["unknown_after_send"]);
  });

  it("fails a notice Telegram refuses for good and sends the next", async () => {
    const test = await setUp();
    await test.record(locked);
    await test.record(frozen);
    test.botApi.failNext("sendMessage", {
      status: 400,
      description: "Bad Request: chat not found",
    });
    await expect(test.outbox.send(live)).resolves.toStrictEqual({ kind: "done" });
    expect(test.botApi.sent().map((sent) => sent.text)).toStrictEqual([frozenText]);
    await expect(test.delivered()).resolves.toStrictEqual(["failed", "sent"]);
  });

  it("writes each notice in the owner's language as it is when the notice goes", async () => {
    const test = await setUp();
    await test.record(locked);
    await test.outbox.send(live);
    test.owner.locale = "zh";
    await test.record(locked);
    await test.outbox.send(live);
    const han = /\p{Script=Han}/u;
    expect(test.botApi.sent().map((sent) => han.test(sent.text))).toStrictEqual([false, true]);
  });
});

describe("the agent's place in the owner's chat", () => {
  const warning = String.fromCodePoint(0x26a0, 0xfe0f);
  const lowGas: Notice = {
    key: "notice.lowGas",
    agent: testAgent,
    values: { wallet: "Main", balance: "0.0005 BNB" },
  };
  const lowGasText = `${warning} Main has 0.0005 BNB left for network fees. Add BNB.`;

  it("puts the agent's name before a notice whose words do not name it, with topics off", async () => {
    const test = await setUp();
    await test.record(lowGas);
    await test.record(frozen);
    await test.record(locked);
    await test.outbox.send(live);
    expect(test.botApi.sent()).toStrictEqual([
      { chatId: ownerId, text: `main · ${lowGasText}` },
      { chatId: ownerId, text: frozenText },
      { chatId: ownerId, text: lockedText },
    ]);
    expect(test.botApi.calls().map((call) => call.method)).not.toContain("getMe");
  });

  it("sends an agent's notices to its own topic, made once with its name", async () => {
    const test = await setUp({ topics: { bot: true, config: true } });
    await test.record(lowGas);
    await test.record(frozen);
    await test.record(locked);
    await test.outbox.send(live);
    const [topic] = test.botApi.topics();
    expect(test.botApi.topics()).toStrictEqual([
      { chatId: ownerId, threadId: topic?.threadId, name: "main" },
    ]);
    expect(test.botApi.sent()).toStrictEqual([
      { chatId: ownerId, text: lowGasText, threadId: topic?.threadId },
      { chatId: ownerId, text: frozenText, threadId: topic?.threadId },
      { chatId: ownerId, text: lockedText },
    ]);
    const methods = test.botApi.calls().map((call) => call.method);
    expect(methods.filter((method) => method !== "sendMessage")).toStrictEqual([
      "getMe",
      "createForumTopic",
    ]);
  });

  it("keeps the agent's topic across a restart", async () => {
    const test = await setUp({ topics: { bot: true, config: true } });
    await test.record(lowGas);
    await test.outbox.send(live);
    await test.record(lowGas);
    await test.outboxOn(test.store).send(live);
    expect(test.botApi.topics()).toHaveLength(1);
    const threads = test.botApi.sent().map((sent) => sent.threadId);
    expect(new Set(threads).size).toBe(1);
  });

  it("names the agent in the chat while the bot has no topics, though the setting is on", async () => {
    const test = await setUp({ topics: { bot: false, config: true } });
    await test.record(lowGas);
    await test.outbox.send(live);
    expect(test.botApi.sent()).toStrictEqual([{ chatId: ownerId, text: `main · ${lowGasText}` }]);
    expect(test.logger.records()).toContainEqual(
      expect.objectContaining({ event: "telegram.topics_off" }),
    );
  });

  it("makes a new topic after the owner deleted the agent's topic, and sends the notice once", async () => {
    const test = await setUp({ topics: { bot: true, config: true } });
    await test.record(lowGas);
    await test.outbox.send(live);
    const [first] = test.botApi.topics().map((topic) => topic.threadId);
    test.botApi.deleteTopic(ownerId, Number(first));
    await test.record(frozen);
    await expect(test.outbox.send(live)).resolves.toStrictEqual({
      kind: "waiting",
      atMs: nowMs + 5_000,
    });
    await expect(test.delivered()).resolves.toStrictEqual(["sent", "queued"]);
    await test.clock.advance(5_000);
    await test.outbox.send(live);
    const [second] = test.botApi.topics().map((topic) => topic.threadId);
    expect(second).not.toBe(first);
    expect(test.botApi.sent().map((sent) => [sent.text, sent.threadId])).toStrictEqual([
      [lowGasText, first],
      [frozenText, second],
    ]);
    await expect(test.delivered()).resolves.toStrictEqual(["sent", "sent"]);
  });

  it("waits while Telegram cannot make the topic now, holding the notices behind", async () => {
    const test = await setUp({ topics: { bot: true, config: true } });
    await test.record(lowGas);
    await test.record(locked);
    test.botApi.failNext("createForumTopic", {
      status: 429,
      description: "Too Many Requests",
      retryAfterS: 3,
    });
    await expect(test.outbox.send(live)).resolves.toStrictEqual({
      kind: "waiting",
      atMs: nowMs + 3_000,
    });
    expect(test.botApi.sent()).toStrictEqual([]);
    await expect(test.delivered()).resolves.toStrictEqual(["queued", "queued"]);
    await test.clock.advance(3_000);
    await test.outbox.send(live);
    expect(test.botApi.sent().map((sent) => sent.text)).toStrictEqual([lowGasText, lockedText]);
  });

  it("sends the notice to the chat with the agent's name when Telegram refuses the topic for good", async () => {
    const test = await setUp({ topics: { bot: true, config: true } });
    await test.record(lowGas);
    test.botApi.failNext("createForumTopic", { status: 400, description: "Bad Request: refused" });
    await test.outbox.send(live);
    expect(test.botApi.sent()).toStrictEqual([{ chatId: ownerId, text: `main · ${lowGasText}` }]);
    expect(test.logger.records()).toContainEqual(
      expect.objectContaining({
        event: "telegram.topic_failed",
        fields: { agentId: testAgent, errorCode: "telegram.api_refused" },
      }),
    );
  });
});

describe("a notice about an intent in the owner's chat", () => {
  it("answers the newest message of the intent's card in the owner's chat", async () => {
    const test = await setUp();
    await keepCard(test.copies, { chatId: ownerId, messageId: 1001, cardVersion: 1 });
    await keepCard(test.copies, { chatId: ownerId, messageId: 1004, cardVersion: 2 });
    await keepCard(test.copies, { chatId: ownerId + 1, messageId: 1005, cardVersion: 2 });
    await test.record(aboutCard);
    await test.outbox.send(live);
    expect(test.botApi.sent()).toStrictEqual([
      { chatId: ownerId, text: aboutCardText, replyTo: 1004 },
    ]);
  });

  it("still answers the card when Telegram cannot parse the notice and it goes as plain text", async () => {
    const test = await setUp();
    await keepCard(test.copies, { chatId: ownerId, messageId: 1004, cardVersion: 1 });
    await test.record(aboutCard);
    test.botApi.failNext("sendMessage", {
      status: 400,
      description: "Bad Request: can't parse entities: unexpected end tag",
    });
    await test.outbox.send(live);
    expect(test.botApi.sent()).toStrictEqual([
      { chatId: ownerId, text: aboutCardText, replyTo: 1004 },
    ]);
    expect(test.botApi.messages().map((message) => message.entities)).toStrictEqual([[]]);
  });

  it("goes on its own when the card has no copy in the owner's chat", async () => {
    const test = await setUp();
    await keepCard(test.copies, { chatId: ownerId + 1, messageId: 1005, cardVersion: 1 });
    await test.record(aboutCard);
    await test.record(locked);
    await test.outbox.send(live);
    expect(test.botApi.sent()).toStrictEqual([
      { chatId: ownerId, text: aboutCardText },
      { chatId: ownerId, text: lockedText },
    ]);
  });

  it("goes on its own when the copies cannot be read, and logs it", async () => {
    const broken = new BinferenceError({ code: "store.busy", message: "The store is busy." });
    const test = await setUp({
      copies: () => ({
        ofIntent: async () => {
          await Promise.resolve();
          throw broken;
        },
      }),
    });
    await test.record(aboutCard);
    await test.outbox.send(live);
    expect(test.botApi.sent()).toStrictEqual([{ chatId: ownerId, text: aboutCardText }]);
    expect(test.logger.records()).toContainEqual(
      expect.objectContaining({
        event: "telegram.notice_card_unread",
        fields: { intentId: intent, errorCode: "store.busy" },
      }),
    );
  });

  it("answers the card with its first message only, when it splits", async () => {
    const test = await setUp();
    await keepCard(test.copies, { chatId: ownerId, messageId: 1001, cardVersion: 1 });
    const long: Notice = {
      key: "notice.walletHeld",
      intent,
      values: { wallet: "w".repeat(3_000) },
      after: [{ key: "alert.woke", values: { agent: "a".repeat(3_000) } }],
    };
    await test.record(long);
    await test.outbox.send(live);
    expect(test.botApi.sent().map((sent) => sent.replyTo)).toStrictEqual([1001, undefined]);
    await expect(test.delivered()).resolves.toStrictEqual(["sent"]);
  });

  it("answers no card from the agent's topic, since cards go to the chat itself", async () => {
    const test = await setUp({ topics: { bot: true, config: true } });
    await keepCard(test.copies, { chatId: ownerId, messageId: 1001, cardVersion: 1 });
    await test.record({ ...aboutCard, agent: testAgent });
    await test.outbox.send(live);
    const [topic] = test.botApi.topics();
    expect(test.botApi.sent()).toStrictEqual([
      { chatId: ownerId, text: aboutCardText, threadId: topic?.threadId },
    ]);
  });
});
