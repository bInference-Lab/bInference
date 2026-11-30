import { type JsonValue, jsonValueSchema } from "@binference/core";
import {
  createManualClock,
  createMemoryLogger,
  createSeededRandom,
} from "@binference/core/testing";
import type { InboxEntry, InboxStore } from "@binference/engine";
import {
  createMemoryAccessStore,
  createMemoryInboxStore,
  createMemoryOwnerStore,
} from "@binference/engine/testing";
import { type MessageLocale, messages } from "@binference/i18n";
import { Api } from "grammy";
import { describe, expect, it } from "vitest";
import { issueStartCode, startCodeLifetimeMs } from "../pairing/start-code.js";
import { createFakeBotApi, fakeBotToken } from "../testing/fake-bot-api.js";
import { marksOf } from "../testing/fake-html.js";
import { ownerId, pressUpdate, strangerId, textUpdate } from "../testing/update-fixtures.js";
import { createTelegramIngress } from "./create-telegram-ingress.js";
import type { OwnerUpdate } from "./decide-update.js";

const live = { signal: new AbortController().signal };
// A public BIP-39 test vector: 24 words, never a real wallet.
const twentyFourWords = [
  "legal winner thank year wave sausage worth useful",
  "legal winner thank year wave sausage worth useful",
  "legal winner thank year wave sausage worth title",
].join(" ");

// A message as a reader sees it: the words between its backticks show in `code`, without them.
function shown(locale: MessageLocale, key: string): string {
  return (messages[locale][key] ?? "").replaceAll("`", "");
}

// A JSON value nested `depth` deep, built without recursion.
function nestedValue(depth: number): JsonValue {
  let value: JsonValue = [];
  for (let level = 1; level < depth; level += 1) {
    value = [value];
  }
  return value;
}

// An entry as an update stored before decision 0416 may read back: U+0000 in place of each
// `{nul}`.
function oldEntry(entry: InboxEntry): InboxEntry {
  const text = JSON.stringify(entry.payload).replaceAll("{nul}", String.raw`\u0000`);
  return { ...entry, payload: jsonValueSchema.parse(JSON.parse(text)) };
}

// An inbox whose entries read back as updates stored before decision 0416.
function oldRowsInbox(): InboxStore {
  const inbox = createMemoryInboxStore();
  return {
    ...inbox,
    unhandled: async (page, call) => (await inbox.unhandled(page, call)).map(oldEntry),
  };
}

async function setUp(
  options: {
    readonly owner?: number;
    readonly locale?: MessageLocale;
    readonly inbox?: InboxStore;
  } = {},
) {
  const botApi = createFakeBotApi();
  const stores = {
    inbox: options.inbox ?? createMemoryInboxStore(),
    access: createMemoryAccessStore(),
    owners: createMemoryOwnerStore(),
  };
  const clock = createManualClock(1_760_000_000_000);
  const logger = createMemoryLogger({ subsystem: "telegram" });
  const delivered: OwnerUpdate[] = [];
  const pairings: (readonly [number, number | undefined])[] = [];
  const replacements: (readonly [number, number])[] = [];
  const ingress = createTelegramIngress({
    api: new Api(fakeBotToken, { fetch: botApi.fetch }),
    stores,
    clock,
    logger,
    display: () => ({
      timeZone: "UTC",
      ...(options.locale === undefined ? {} : { locale: options.locale }),
    }),
    onOwnerUpdate: async (update) => {
      delivered.push(update);
      await Promise.resolve();
    },
    onOwnerPaired: (replaced) => {
      pairings.push([clock.now(), replaced?.userId]);
    },
    onOwnerReplaced: (replaced) => {
      replacements.push([replaced.userId, botApi.sent().length]);
    },
  });
  if (options.owner !== undefined) {
    await stores.owners.bind({ userId: options.owner, pairedAtMs: 1 }, live);
  }
  const receive = async (...updates: readonly JsonValue[]): Promise<void> =>
    updates.reduce(async (previous, update) => {
      await previous;
      await ingress.receive(update, live);
    }, Promise.resolve());
  return { botApi, stores, clock, logger, delivered, pairings, replacements, ingress, receive };
}

async function startCode(context: Awaited<ReturnType<typeof setUp>>): Promise<string> {
  const issued = await issueStartCode(
    {
      access: context.stores.access,
      clock: context.clock,
      random: createSeededRandom(5),
      botUsername: "binference_test_bot",
    },
    live,
  );
  return new URL(issued.link.reveal()).searchParams.get("start") ?? "";
}

describe("the Telegram ingress", () => {
  it("ignores anyone but the owner, whose unknown start code pairs nobody", async () => {
    const context = await setUp({ owner: ownerId });
    await context.receive(
      textUpdate({ updateId: 1, from: strangerId, text: "hello" }),
      textUpdate({ updateId: 2, from: strangerId, text: "/start abcdefghijklmnopqrstuv" }),
      textUpdate({ updateId: 3, from: strangerId, text: twentyFourWords }),
      pressUpdate(4, strangerId, "bnf1:c:y:abc"),
    );
    expect(context.delivered).toStrictEqual([]);
    expect(context.botApi.sent()).toStrictEqual([
      { chatId: strangerId, text: shown("en", "telegram.pairRefused") },
    ]);
    expect(await context.stores.owners.get(live)).toStrictEqual({ userId: ownerId, pairedAtMs: 1 });
    expect(context.pairings).toStrictEqual([]);
    expect(context.botApi.deleted()).toStrictEqual([]);
    expect(
      await context.stores.inbox.unhandled({ keyPrefix: "tg:", limit: 10 }, live),
    ).toStrictEqual([]);
  });

  it("tells a person how to pair when they tap Start on a bot with no owner yet", async () => {
    const context = await setUp();
    await context.receive(
      textUpdate({ updateId: 6, from: strangerId, text: "/start" }),
      textUpdate({ updateId: 7, from: strangerId, text: "hello" }),
    );
    expect(context.botApi.sent()).toStrictEqual([
      { chatId: strangerId, text: shown("en", "telegram.howToPair") },
    ]);
    expect(marksOf(context.botApi.messages()[0])).toStrictEqual([
      ["code", "binference telegram pair"],
    ]);
    expect(await context.stores.owners.get(live)).toBeUndefined();
    expect(context.delivered).toStrictEqual([]);
  });

  it("stays silent to a bare Start from anyone once the bot has an owner", async () => {
    const context = await setUp({ owner: ownerId });
    await context.receive(textUpdate({ updateId: 8, from: strangerId, text: "/start" }));
    expect(context.botApi.sent()).toStrictEqual([]);
  });

  it("deletes a 24-word message from the owner unseen and answers with the warning", async () => {
    const context = await setUp({ owner: ownerId });
    const update = textUpdate({ updateId: 5, from: ownerId, text: twentyFourWords, messageId: 77 });
    await context.receive(update);
    expect(context.botApi.deleted()).toStrictEqual([{ chatId: ownerId, messageId: 77 }]);
    expect(context.botApi.sent()).toStrictEqual([
      { chatId: ownerId, text: messages.en["telegram.secretDeleted"] },
    ]);
    expect(context.delivered).toStrictEqual([]);
    const stored = await context.stores.inbox.admit(
      { source: "telegram", sourceKey: "tg:7012345678:5", payload: null, receivedAtMs: 0 },
      live,
    );
    expect(stored.kind).toBe("repeat");
    expect(JSON.stringify(stored.entry)).not.toMatch(/winner|sausage/);
    expect(JSON.stringify(context.logger.records())).not.toMatch(/winner|sausage/);
  });

  it("deletes a pasted transaction hash unseen and suggests its explorer link instead", async () => {
    const context = await setUp({ owner: ownerId });
    const hash = `0x${"9f".repeat(32)}`;
    await context.receive(textUpdate({ updateId: 12, from: ownerId, text: hash, messageId: 78 }));
    expect(context.botApi.deleted()).toStrictEqual([{ chatId: ownerId, messageId: 78 }]);
    const [warning] = context.botApi.sent().map((sent) => sent.text);
    expect(warning).toBe(messages.en["telegram.secretDeleted"]);
    expect(warning).toContain("block explorer link");
    expect(context.delivered).toStrictEqual([]);
    expect(JSON.stringify(context.logger.records())).not.toContain("9f9f");
  });

  it("warns in the owner's language, or the language of the owner's Telegram", async () => {
    const chosen = await setUp({ owner: ownerId, locale: "zh" });
    await chosen.receive(textUpdate({ updateId: 6, from: ownerId, text: twentyFourWords }));
    const fromApp = await setUp({ owner: ownerId });
    const update = textUpdate({
      updateId: 7,
      from: ownerId,
      text: twentyFourWords,
      languageCode: "zh-hans",
    });
    await fromApp.receive(update);
    const warning = messages.zh["telegram.secretDeleted"];
    expect(chosen.botApi.sent().map((sent) => sent.text)).toStrictEqual([warning]);
    expect(fromApp.botApi.sent().map((sent) => sent.text)).toStrictEqual([warning]);
  });

  it("hands the owner's messages, edits and button presses on, and nothing twice", async () => {
    const context = await setUp({ owner: ownerId });
    const message = textUpdate({ updateId: 8, from: ownerId, text: "buy 0.1 BNB of CAKE" });
    const edit = textUpdate({ updateId: 9, from: ownerId, text: "buy 0.2", isEdit: true });
    const forward = textUpdate({ updateId: 10, from: ownerId, text: "news", isForwarded: true });
    await context.receive(
      message,
      edit,
      forward,
      pressUpdate(11, ownerId, "bnf1:c:y:abc"),
      message,
    );
    expect(context.delivered.map((update) => [update.kind, update.updateId])).toStrictEqual([
      ["message", 8],
      ["edit", 9],
      ["message", 10],
      ["callback", 11],
    ]);
    expect(context.delivered[2]).toMatchObject({ isForwarded: true, text: "news" });
  });

  it("hands the owner's words on and stores them with U+FFFD in place of U+0000", async () => {
    const context = await setUp({ owner: ownerId });
    await context.receive(textUpdate({ updateId: 12, from: ownerId, text: "gm\u0000ser" }));
    expect(context.delivered).toMatchObject([
      { kind: "message", updateId: 12, text: `gm${String.fromCodePoint(0xfffd)}ser` },
    ]);
  });

  it("hands on an update stored before decision 0416 with U+FFFD in place of its U+0000", async () => {
    const context = await setUp({ owner: ownerId, inbox: oldRowsInbox() });
    await context.receive(textUpdate({ updateId: 13, from: ownerId, text: "gm{nul}ser" }));
    expect(context.delivered).toMatchObject([
      { kind: "message", updateId: 13, text: `gm${String.fromCodePoint(0xfffd)}ser` },
    ]);
  });

  it("drops an update nested past the bound with a log line, and handles the next one", async () => {
    const context = await setUp({ owner: ownerId });
    const deep = { update_id: 14, message: { x: nestedValue(10_000) } };
    await context.receive(deep, textUpdate({ updateId: 15, from: ownerId, text: "status" }));
    expect(context.delivered.map((update) => update.updateId)).toStrictEqual([15]);
    expect(context.logger.records().map(({ event }) => event)).toContain(
      "telegram.update_too_deep",
    );
  });

  it("ignores groups, bots and posts on behalf of a chat, even from the owner's id", async () => {
    const context = await setUp({ owner: ownerId });
    await context.receive(
      textUpdate({ updateId: 12, from: ownerId, text: "hi", chatId: -100, chatType: "group" }),
      textUpdate({ updateId: 13, from: ownerId, text: "hi", isBot: true }),
      textUpdate({
        updateId: 14,
        from: ownerId,
        text: twentyFourWords,
        chatId: -100,
        chatType: "supergroup",
      }),
      {
        update_id: 15,
        message: {
          message_id: 1,
          chat: { id: ownerId, type: "private" },
          from: { id: ownerId, is_bot: false },
          sender_chat: { id: -5 },
          text: "x",
        },
      },
      { update_id: 16, my_chat_member: { chat: { id: ownerId } } },
    );
    expect(context.delivered).toStrictEqual([]);
    expect(context.botApi.sent()).toStrictEqual([]);
    expect(context.botApi.deleted()).toStrictEqual([]);
  });

  it("makes the first person with a valid start code the owner, and says so once", async () => {
    const context = await setUp();
    const code = await startCode(context);
    await context.receive(
      textUpdate({ updateId: 17, from: strangerId, text: "hello" }),
      textUpdate({ updateId: 18, from: ownerId, text: `/start ${code}` }),
      textUpdate({ updateId: 19, from: strangerId, text: `/start ${code}` }),
      textUpdate({ updateId: 20, from: ownerId, text: "status" }),
    );
    expect(await context.stores.owners.get(live)).toStrictEqual({
      userId: ownerId,
      pairedAtMs: context.clock.now(),
    });
    expect(context.botApi.sent()).toStrictEqual([
      { chatId: ownerId, text: messages.en["telegram.paired"] },
      { chatId: strangerId, text: shown("en", "telegram.pairRefused") },
    ]);
    expect(context.botApi.messages()[0]?.text.split("\n")).toStrictEqual([
      "This bot is yours now. Your agents' cards come here and wait for your tap: nothing trades without one unless you turn on auto mode. Alerts come here too.",
      "",
      "First steps:",
      "1. /status shows binference and your agents.",
      "2. /wallet shows each wallet's address, to fund it.",
      "3. Write to your agent here, for example: What can you trade?",
      "",
      "/help lists every command.",
    ]);
    expect(context.botApi.messages()[0]?.buttons).toStrictEqual([
      [
        { text: "Status", data: "bnf1:g:status" },
        { text: "Wallet", data: "bnf1:g:wallet" },
        { text: "Help", data: "bnf1:g:help" },
      ],
    ]);
    expect(context.botApi.messages()[1]?.buttons).toStrictEqual([]);
    expect(context.delivered.map((update) => update.updateId)).toStrictEqual([20]);
    expect(context.pairings).toStrictEqual([[context.clock.now(), undefined]]);
    expect(context.replacements).toStrictEqual([]);
  });

  it("pairs someone else in the owner's place with a new code, and tells the owner it replaced", async () => {
    const context = await setUp({ owner: ownerId, locale: "zh" });
    const code = await startCode(context);
    await context.receive(
      textUpdate({ updateId: 40, from: strangerId, text: `/start ${code}` }),
      textUpdate({ updateId: 41, from: ownerId, text: "status" }),
      textUpdate({ updateId: 42, from: strangerId, text: "status" }),
    );
    expect(await context.stores.owners.get(live)).toStrictEqual({
      userId: strangerId,
      pairedAtMs: context.clock.now(),
    });
    expect(context.botApi.sent()).toStrictEqual([
      { chatId: strangerId, text: messages.zh["telegram.paired"] },
      { chatId: ownerId, text: shown("zh", "telegram.pairingEnded") },
    ]);
    expect(marksOf(context.botApi.messages()[1])).toStrictEqual([
      ["code", "binference telegram pair"],
      ["code", "binference freeze"],
    ]);
    expect(context.botApi.messages()[0]?.buttons.map((row) => row.map(({ text }) => text))).toEqual(
      [[messages.zh["cmd.go.status"], messages.zh["cmd.go.wallet"], messages.zh["cmd.go.help"]]],
    );
    expect(context.delivered.map((update) => update.updateId)).toStrictEqual([42]);
    expect(context.pairings).toStrictEqual([[context.clock.now(), ownerId]]);
    expect(context.replacements).toStrictEqual([[ownerId, 0]]);
    expect(context.logger.records().map((record) => record.event)).toContain(
      "telegram.owner_replaced",
    );
  });

  it("answers the owner who opens the link again, and pairs nobody from a forward or an edit", async () => {
    const context = await setUp();
    const code = await startCode(context);
    await context.receive(
      textUpdate({ updateId: 21, from: ownerId, text: `/start ${code}`, isForwarded: true }),
      textUpdate({ updateId: 22, from: ownerId, text: `/start ${code}`, isEdit: true }),
    );
    expect(await context.stores.owners.get(live)).toBeUndefined();
    await context.receive(
      textUpdate({ updateId: 23, from: ownerId, text: `/start@binference_test_bot ${code}` }),
      textUpdate({ updateId: 24, from: ownerId, text: `/start ${code}` }),
    );
    expect(context.botApi.sent().map((sent) => sent.text)).toStrictEqual([
      messages.en["telegram.paired"],
      messages.en["telegram.paired"],
    ]);
  });

  it("welcomes the owner's own Start again and hands it to no agent", async () => {
    const context = await setUp({ owner: ownerId });
    await context.receive(
      textUpdate({ updateId: 28, from: ownerId, text: "/start" }),
      textUpdate({ updateId: 29, from: ownerId, text: "/start@binference_test_bot" }),
      textUpdate({ updateId: 30, from: ownerId, text: "/start", isForwarded: true }),
    );
    expect(context.botApi.sent().map((sent) => sent.text)).toStrictEqual([
      messages.en["telegram.paired"],
      messages.en["telegram.paired"],
    ]);
    expect(context.botApi.messages()[0]?.buttons).toStrictEqual([
      [
        { text: "Status", data: "bnf1:g:status" },
        { text: "Wallet", data: "bnf1:g:wallet" },
        { text: "Help", data: "bnf1:g:help" },
      ],
    ]);
    expect(context.delivered.map((update) => update.updateId)).toStrictEqual([30]);
  });

  it("refuses an unknown, expired or used start code and binds nobody", async () => {
    const context = await setUp();
    const code = await startCode(context);
    await context.receive(textUpdate({ updateId: 25, from: ownerId, text: "/start wrongcode" }));
    await context.clock.advance(startCodeLifetimeMs);
    await context.receive(textUpdate({ updateId: 26, from: ownerId, text: `/start ${code}` }));
    const fresh = await setUp();
    const used = await startCode(fresh);
    await fresh.stores.access.usePairCode(
      { codeHash: (await import("../pairing/start-code.js")).startCodeHash(used), atMs: 1 },
      live,
    );
    await fresh.receive(textUpdate({ updateId: 27, from: ownerId, text: `/start ${used}` }));
    const refused = shown("en", "telegram.pairRefused");
    expect(context.botApi.sent().map((sent) => sent.text)).toStrictEqual([refused, refused]);
    expect(fresh.botApi.sent().map((sent) => sent.text)).toStrictEqual([refused]);
    expect(await context.stores.owners.get(live)).toBeUndefined();
    expect(await fresh.stores.owners.get(live)).toBeUndefined();
  });

  it("leaves an update for the next pass while Telegram is unreachable", async () => {
    const context = await setUp({ owner: ownerId });
    context.botApi.failNext("deleteMessage", "network");
    await context.receive(textUpdate({ updateId: 28, from: ownerId, text: twentyFourWords }));
    expect(context.botApi.deleted()).toStrictEqual([]);
    expect(
      await context.stores.inbox.unhandled({ keyPrefix: "tg:", limit: 10 }, live),
    ).toHaveLength(1);
    await context.ingress.resume(live);
    expect(context.botApi.deleted()).toHaveLength(1);
    expect(context.botApi.sent()).toHaveLength(1);
    expect(
      await context.stores.inbox.unhandled({ keyPrefix: "tg:", limit: 10 }, live),
    ).toStrictEqual([]);
  });

  it("counts a message Telegram no longer has as deleted, and drops an update Telegram refuses", async () => {
    const context = await setUp({ owner: ownerId });
    context.botApi.failNext("deleteMessage", {
      status: 400,
      description: "message to delete not found",
    });
    await context.receive(textUpdate({ updateId: 29, from: ownerId, text: twentyFourWords }));
    expect(context.botApi.sent()).toHaveLength(1);
    context.botApi.failNext("sendMessage", {
      status: 403,
      description: "bot was blocked by the user",
    });
    await context.receive(textUpdate({ updateId: 30, from: ownerId, text: twentyFourWords }));
    expect(context.botApi.sent()).toHaveLength(1);
    expect(
      await context.stores.inbox.unhandled({ keyPrefix: "tg:", limit: 10 }, live),
    ).toStrictEqual([]);
    expect(context.logger.records().map((record) => record.fields.errorCode)).toContain(
      "telegram.api_refused",
    );
  });

  it("drops a stored entry it cannot read and handles the ones after it", async () => {
    const context = await setUp({ owner: ownerId });
    const draft = { source: "telegram", receivedAtMs: 1 } as const;
    await context.stores.inbox.admit(
      { ...draft, sourceKey: "tg:7012345678:31", payload: "?" },
      live,
    );
    await context.stores.inbox.admit(
      { ...draft, sourceKey: "tg:9:32", payload: "other bot" },
      live,
    );
    await context.receive(textUpdate({ updateId: 33, from: ownerId, text: "status" }));
    expect(context.delivered.map((update) => update.updateId)).toStrictEqual([33]);
    const left = await context.stores.inbox.unhandled({ keyPrefix: "tg:", limit: 10 }, live);
    expect(left.map((entry) => entry.sourceKey)).toStrictEqual(["tg:9:32"]);
    expect(context.logger.records().map((record) => record.event)).toContain(
      "telegram.unreadable_entry",
    );
  });

  it("handles its own updates behind a full page of another source's entries", async () => {
    const context = await setUp({ owner: ownerId });
    const alerts = Array.from({ length: 60 }, (_, n) => ({
      source: "webhook" as const,
      sourceKey: `wh:${String(n + 1)}`,
      payload: { rule: "whr_test", event: n + 1 },
      receivedAtMs: 1,
    }));
    await alerts.reduce(async (previous, alert) => {
      await previous;
      await context.stores.inbox.admit(alert, live);
    }, Promise.resolve());
    await context.receive(textUpdate({ updateId: 34, from: ownerId, text: "status" }));
    expect(context.delivered.map((update) => update.updateId)).toStrictEqual([34]);
  });

  it("refuses to store an update without a whole update id", async () => {
    const context = await setUp({ owner: ownerId });
    await expect(context.ingress.receive({ message: {} }, live)).rejects.toMatchObject({
      code: "telegram.bad_update",
    });
  });
});
