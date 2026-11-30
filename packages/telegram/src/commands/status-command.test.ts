import { type AccountRef, accountRefSchema } from "@binference/chain";
import { err, ok } from "@binference/core";
import type { OwnerChatHandlers } from "@binference/engine/surfaces";
import { type PortfolioView, protocolIdSchema, type ResultOf } from "@binference/protocol";
import { describe, expect, it } from "vitest";
import { ownerId } from "../testing/update-fixtures.js";
import { type CommandBot, startCommandBot } from "./test-command-bot.js";

const agent = protocolIdSchema("agent").parse("agt_0190f1c2-3a4b-7c5d-8e6f-0000000000a1");
const rescueAddress = accountRefSchema.parse("fake:1:0x00000000000000000000000000000000000000a1");
const nextAddress = accountRefSchema.parse("fake:1:0x00000000000000000000000000000000000000b2");
const nowMs = Date.UTC(2026, 9, 10, 9, 30, 0);
const warn = `${String.fromCodePoint(0x26a0)}${String.fromCodePoint(0xfe0f)}`;
const paper = String.fromCodePoint(0x1f9ea);
type EngineStatus = ResultOf<"engine/status">;

const status: EngineStatus = {
  state: "ready",
  version: "2026.10.0",
  protocol: 1,
  frozen: false,
  agents: [{ id: agent, mode: "paper", frozen: false }],
  health: [{ signal: "prices", state: "ok" }],
};
const emptyPortfolio: PortfolioView = {
  balances: [],
  positions: [],
  totalUsdMicros: 0n,
  assets: {},
};
const views = [
  [
    { text: "Balance", data: "bnf1:g:balance" },
    { text: "Positions", data: "bnf1:g:positions" },
    { text: "Auto orders", data: "bnf1:g:orders" },
  ],
  [
    { text: "Wallet", data: "bnf1:g:wallet" },
    { text: "Limits", data: "bnf1:g:limits" },
    { text: "Model spend", data: "bnf1:g:spend" },
  ],
];

/** An engine whose rescue address changes to `next` until a cancel stops it. */
function rescueChanging(next: AccountRef = nextAddress) {
  const cancels: string[] = [];
  let waits = true;
  const handlers: OwnerChatHandlers = {
    "engine/status": async () => Promise.resolve(ok(status)),
    "safety/status": async () => {
      const pending = { pendingRescueAddress: next, pendingRescueAt: nowMs + 86_400_000 };
      return Promise.resolve(ok({ frozen: false, rescueAddress, ...(waits ? pending : {}) }));
    },
    "safety/cancelRescueChange": async () => {
      cancels.push("safety/cancelRescueChange");
      waits = false;
      return Promise.resolve(ok({}));
    },
    "portfolio/get": async () => Promise.resolve(ok(emptyPortfolio)),
  };
  return { handlers, cancels };
}

/** The last line `/status` shows when its health signals read so. */
async function healthShown(health: EngineStatus["health"]): Promise<string | undefined> {
  const bot = await startCommandBot({
    "engine/status": async () => Promise.resolve(ok({ ...status, health })),
    "safety/status": async () => Promise.resolve(ok({ frozen: false, rescueAddress })),
  });
  await bot.send("/status");
  return bot.texts()[0]?.split("\n").at(-1);
}

async function pressOn(bot: CommandBot, data: string): Promise<void> {
  const [message] = bot.botApi.messages();
  await bot.receive(bot.botApi.press({ from: ownerId, data, messageId: message?.messageId ?? 0 }));
}

// The buttons of a /status whose cancel was pressed while the engine's status no longer reads.
async function buttonsAfterUnreadStatus(press: { readonly sendsKeyboard: boolean }) {
  const reads = { status: 0 };
  const bot = await startCommandBot({
    ...rescueChanging().handlers,
    "engine/status": async () => {
      reads.status += 1;
      return Promise.resolve(reads.status === 1 ? ok(status) : err("engine.starting"));
    },
  });
  await bot.send("/status");
  const [message] = bot.botApi.messages();
  const data = "bnf1:p:R:0x00000000000000000000000000000000000000b2";
  const at = { from: ownerId, data, messageId: message?.messageId ?? 0 };
  await bot.receive(bot.botApi.press({ ...at, ...press }));
  return bot.botApi.messages()[0]?.buttons;
}

describe("the /status hub", () => {
  it("shows each part apart, the summary in bold, and opens the views it leads to", async () => {
    const bot = await startCommandBot({
      "engine/status": async () => Promise.resolve(ok(status)),
      "safety/status": async () => Promise.resolve(ok({ frozen: false, rescueAddress })),
    });
    await bot.send("/status");
    expect(bot.texts()).toStrictEqual([
      [
        "binference 2026.10.0 is running.",
        "",
        "Rescue address: 0x00000000000000000000000000000000000000a1",
        "",
        `${agent} · ${paper} Paper`,
        "",
        "Health: the 1 signal is fine.",
      ].join("\n"),
    ]);
    expect(bot.marks(0)).toStrictEqual([
      ["bold", "binference 2026.10.0 is running."],
      ["code", "0x00000000000000000000000000000000000000a1"],
    ]);
    expect(bot.botApi.messages()[0]?.buttons).toStrictEqual(views);
  });

  it("puts a red cancel above the views while a new rescue address waits", async () => {
    const bot = await startCommandBot(rescueChanging().handlers);
    await bot.send("/status");
    expect(bot.texts()[0]?.split("\n").slice(2, 4)).toStrictEqual([
      "Rescue address: 0x00000000000000000000000000000000000000a1",
      `${warn} The rescue address changes to 0x00000000000000000000000000000000000000b2 at Oct 11, 2026, 09:30:00. Not you? Tap Cancel the change below, or run binference rescue cancel on the machine.`,
    ]);
    expect(bot.marks(0).slice(1)).toStrictEqual([
      ["code", "0x00000000000000000000000000000000000000a1"],
      ["code", "0x00000000000000000000000000000000000000b2"],
      ["code", "binference rescue cancel"],
    ]);
    expect(bot.botApi.messages()[0]?.buttons).toStrictEqual([
      [
        {
          text: "Cancel the change",
          data: "bnf1:p:R:0x00000000000000000000000000000000000000b2",
          style: "danger",
        },
      ],
      ...views,
    ]);
  });

  it("cancels the rescue address that waits at a tap on its button", async () => {
    const engine = rescueChanging();
    const bot = await startCommandBot(engine.handlers);
    await bot.send("/status");
    await pressOn(bot, "bnf1:p:R:0x00000000000000000000000000000000000000b2");
    expect(engine.cancels).toStrictEqual(["safety/cancelRescueChange"]);
    expect(bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([undefined]);
    // The status shows again as it stands: no change waits, and the views stay under it.
    const [message] = bot.botApi.messages();
    expect(message?.text).not.toContain("The rescue address changes to");
    expect(message?.text.split("\n").slice(0, 3)).toStrictEqual([
      "binference 2026.10.0 is running.",
      "",
      "Rescue address: 0x00000000000000000000000000000000000000a1",
    ]);
    expect(message?.buttons).toStrictEqual(views);
  });

  it("sends the machine's command alone when the waiting address fits no button", async () => {
    const long = accountRefSchema.parse(`fake:1:0x${"c".repeat(60)}`);
    const bot = await startCommandBot(rescueChanging(long).handlers);
    await bot.send("/status");
    expect(bot.texts()[0]).toContain("Not you? Run binference rescue cancel on the machine.");
    expect(bot.botApi.messages()[0]?.buttons).toStrictEqual(views);
  });

  it.each([
    [[{ signal: "prices", state: "warn" }], "1 needs a look"],
    [
      [
        { signal: "prices", state: "fail" },
        { signal: "wallets", state: "fail" },
      ],
      "2 signals failing",
    ],
    [
      [
        { signal: "prices", state: "fail" },
        { signal: "wallets", state: "warn" },
        { signal: "relays", state: "warn" },
      ],
      "1 signal failing, 2 need a look",
    ],
  ] as const)("names only the health counts above zero: %j", async (health, counts) => {
    expect(await healthShown(health)).toBe(
      `${warn} Health: ${counts}. Run binference health on the machine.`,
    );
  });

  it("sends a view as new messages at a tap and keeps the buttons where they are", async () => {
    const bot = await startCommandBot(rescueChanging().handlers);
    await bot.send("/status");
    await pressOn(bot, "bnf1:g:balance");
    expect(bot.texts().slice(1)).toStrictEqual(["No agent wallet holds anything yet."]);
    expect(bot.botApi.messages()[0]?.buttons).toHaveLength(3);
    expect(bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([undefined]);
  });

  it("sends itself again as plain text with its buttons when Telegram cannot parse it", async () => {
    const bot = await startCommandBot(rescueChanging().handlers);
    const unparsed = { status: 400, description: "Bad Request: can't parse entities: at 3" };
    bot.botApi.failNext("sendMessage", unparsed);
    await bot.send("/status");
    const [message] = bot.botApi.messages();
    expect(message?.text.split("\n")[0]).toBe("binference 2026.10.0 is running.");
    expect(message?.entities).toStrictEqual([]);
    expect(message?.buttons).toStrictEqual([
      [
        {
          text: "Cancel the change",
          data: "bnf1:p:R:0x00000000000000000000000000000000000000b2",
          style: "danger",
        },
      ],
      ...views,
    ]);
  });

  it.each([
    ["its cancel's row", true, views],
    ["every row, since Telegram sent none with the press,", false, []],
  ] as const)("drops %s when it cannot draw the status again", async (_name, keyboard, left) => {
    expect(await buttonsAfterUnreadStatus({ sendsKeyboard: keyboard })).toStrictEqual(left);
  });

  it("sends a view in the topic thread the pressed status sits in", async () => {
    const bot = await startCommandBot(rescueChanging().handlers);
    await bot.send("/status", { threadId: 7 });
    await pressOn(bot, "bnf1:g:balance");
    expect(bot.botApi.sent().map((sent) => sent.threadId)).toStrictEqual([7, 7]);
  });
});
