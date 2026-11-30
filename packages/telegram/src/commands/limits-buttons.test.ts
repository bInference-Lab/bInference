import { bpsSchema, err, ok } from "@binference/core";
import type { OwnerChatHandlers } from "@binference/engine/surfaces";
import { type LimitsView, protocolIdSchema, type ResultOf } from "@binference/protocol";
import { describe, expect, it } from "vitest";
import { ownerId } from "../testing/update-fixtures.js";
import { startCommandBot } from "./test-command-bot.js";

const agent = protocolIdSchema("agent").parse("agt_0190f1c2-3a4b-7c5d-8e6f-0000000000a1");
const status: ResultOf<"engine/status"> = {
  state: "ready",
  version: "2026.10.0",
  protocol: 1,
  frozen: false,
  agents: [{ id: agent, mode: "live", frozen: false }],
  health: [],
};
const limits = {
  agent,
  changedAt: 1,
  perTradeUsdMicros: 100_000_000n,
  rollingDayUsdMicros: 0n,
  slippageRegistryBps: bpsSchema.parse(50),
  slippageOtherBps: bpsSchema.parse(1),
} as unknown as LimitsView;
// Looser limits that wait a day, and the cancel under `/limits` bound to that moment.
const pending = { changes: { perTradeUsdMicros: 500_000_000n }, effectiveAt: 86_400_000 };
const cancelLimits = `bnf1:p:L:${agent}:1ffuo0`;

function halve(code: "p" | "d" | "v" | "o", of: string = agent): string {
  return `bnf1:t:h:${code}:${of}`;
}

/** How a test's engine answers: its limits at the start, and a refusal of every `limit/set`. */
interface KeeperOptions {
  readonly refusal?: "auth.scope";
  readonly start?: LimitsView;
}

/**
 * An engine that keeps one agent's limits, takes every change `limit/set` asks for, and drops the
 * looser ones that wait at `limit/cancelPending`.
 */
function limitKeeper({ refusal, start = limits }: KeeperOptions) {
  const sets: unknown[] = [];
  const setFor: unknown[] = [];
  const cancels: unknown[] = [];
  let current = start;
  const handlers: OwnerChatHandlers = {
    "engine/status": async () => Promise.resolve(ok(status)),
    "limit/get": async () => Promise.resolve(ok(current)),
    "limit/set": async ({ args }) => {
      sets.push(args.changes);
      setFor.push(args.agent);
      current = { ...current, ...args.changes };
      return Promise.resolve(refusal === undefined ? ok(current) : err(refusal));
    },
    "limit/cancelPending": async ({ args }) => {
      cancels.push(args);
      const { pending: _pending, ...kept } = current;
      current = kept;
      return Promise.resolve(ok(current));
    },
  };
  return { handlers, sets, setFor, cancels };
}

async function shownLimits(options: KeeperOptions = {}) {
  const keeper = limitKeeper(options);
  const bot = await startCommandBot(keeper.handlers);
  await bot.send("/limits");
  const [message] = bot.botApi.messages();
  const press = async (data: string): Promise<void> =>
    bot.receive(bot.botApi.press({ from: ownerId, data, messageId: message?.messageId ?? 0 }));
  return { bot, keeper, press };
}

describe("the /limits buttons", () => {
  it("show a button for each cap and slippage limit above zero", async () => {
    const { bot } = await shownLimits();
    expect(bot.botApi.messages()[0]?.buttons).toStrictEqual([
      [{ text: "Halve the per-trade cap", data: halve("p") }],
      [{ text: "Halve the slippage limit on verified tokens", data: halve("v") }],
      [{ text: "Halve the slippage limit on other tokens", data: halve("o") }],
    ]);
  });

  it("halve a limit at a tap, show the limits again, and halve it again at the next", async () => {
    const { bot, keeper, press } = await shownLimits();
    await press(halve("p"));
    await press(halve("p"));
    expect(keeper.sets).toStrictEqual([
      { perTradeUsdMicros: 50_000_000n },
      { perTradeUsdMicros: 25_000_000n },
    ]);
    expect(bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([
      "Per-trade cap is $50.00 now.",
      "Per-trade cap is $25.00 now.",
    ]);
    const [message] = bot.botApi.messages();
    expect(message?.text.split("\n")[1]).toBe("Per-trade cap: $25.00");
    expect(message?.buttons).toHaveLength(3);
  });

  it("halve the limit of the agent the reply names, not the one the chat talks to now", async () => {
    const other = protocolIdSchema("agent").parse("agt_0190f1c2-3a4b-7c5d-8e6f-0000000000b2");
    const { keeper, press } = await shownLimits();
    await press(halve("p", other));
    expect(keeper.setFor).toStrictEqual([other]);
  });

  it("halve for the chat's agent at a button sent before replies named one", async () => {
    const { keeper, press } = await shownLimits();
    await press("bnf1:t:h:perTradeUsdMicros");
    expect([keeper.sets, keeper.setFor]).toStrictEqual([
      [{ perTradeUsdMicros: 50_000_000n }],
      [agent],
    ]);
  });

  it("keep the bold heading, the command in code and the cancel of looser limits after a halving", async () => {
    const { bot, press } = await shownLimits({ start: { ...limits, pending } });
    await press(halve("o"));
    const [message] = bot.botApi.messages();
    expect(bot.marks(0)).toStrictEqual([
      ["bold", `Limits of ${agent} in effect now:`],
      ["code", "binference limit cancel"],
    ]);
    expect(message?.buttons.map(([button]) => button)).toStrictEqual([
      { text: "Cancel looser limits", data: cancelLimits, style: "danger" },
      { text: "Halve the per-trade cap", data: halve("p") },
      { text: "Halve the slippage limit on verified tokens", data: halve("v") },
    ]);
  });

  it("cancel the looser limits that wait, then show the limits again without them", async () => {
    const { bot, keeper, press } = await shownLimits({ start: { ...limits, pending } });
    expect(bot.texts()[0]).toContain("These looser limits apply at");
    await press(cancelLimits);
    expect(keeper.cancels).toStrictEqual([{ agent }]);
    const [message] = bot.botApi.messages();
    expect(message?.text).not.toContain("These looser limits apply at");
    expect(message?.text.split("\n").at(-1)).toBe(
      "Each Halve button halves its limit at once; a second tap halves it again. Nothing here loosens a limit.",
    );
    expect(message?.buttons.map(([button]) => button?.data)).toStrictEqual([
      halve("p"),
      halve("v"),
      halve("o"),
    ]);
  });

  it("cancel nothing when other looser limits wait than the ones the reply showed", async () => {
    const later = { ...pending, effectiveAt: 86_400_001 };
    const { bot, keeper, press } = await shownLimits({ start: { ...limits, pending: later } });
    await press(cancelLimits);
    expect(keeper.cancels).toStrictEqual([]);
    expect(bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([
      "Other looser limits wait. This button cancels only the ones its message showed; /limits shows them.",
    ]);
    expect(bot.botApi.messages()[0]?.buttons[0]).toStrictEqual([
      { text: "Cancel looser limits", data: `bnf1:p:L:${agent}:1ffuo1`, style: "danger" },
    ]);
  });

  it("edit the limits as plain text with their buttons when Telegram cannot parse them", async () => {
    const { bot, press } = await shownLimits();
    const unparsed = { status: 400, description: "Bad Request: can't parse entities: at 3" };
    bot.botApi.failNext("editMessageText", unparsed);
    await press(halve("p"));
    const [message] = bot.botApi.messages();
    expect(message?.text.split("\n")[1]).toBe("Per-trade cap: $50.00");
    expect(message?.entities).toStrictEqual([]);
    expect(message?.buttons.map(([button]) => button?.data)).toStrictEqual([
      halve("p"),
      halve("v"),
      halve("o"),
    ]);
  });

  it("halve a rate down to zero, rounding down, and then take its button away", async () => {
    const { bot, keeper, press } = await shownLimits();
    await press(halve("o"));
    expect(keeper.sets).toStrictEqual([{ slippageOtherBps: 0 }]);
    expect(bot.botApi.messages()[0]?.buttons.map(([button]) => button?.data)).toStrictEqual([
      halve("p"),
      halve("v"),
    ]);
  });

  it("say a limit at zero is at its lowest, and set nothing", async () => {
    const { bot, keeper, press } = await shownLimits();
    await press(halve("d"));
    expect(keeper.sets).toStrictEqual([]);
    expect(bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([
      "24-hour cap is $0.00 already, the lowest it goes.",
    ]);
  });

  it("do nothing for data no /limits button carries", async () => {
    const { bot, keeper, press } = await shownLimits();
    await press("bnf1:t:h:venues");
    await press("bnf1:t:x:perTradeUsdMicros");
    await press(`bnf1:t:h:x:${agent}`);
    await press("bnf1:t:h:p:agt_not-an-id");
    expect([keeper.sets, bot.botApi.answers()]).toStrictEqual([[], []]);
  });

  it("say a refusal in the chat and stop the button's spinner", async () => {
    const { bot, press } = await shownLimits({ refusal: "auth.scope" });
    await press(halve("p"));
    expect(bot.texts().at(-1)).toBe(
      "This client may not do that. Use the console or the CLI on the machine.",
    );
    expect(bot.botApi.answers().map((answer) => answer.text)).toStrictEqual([undefined]);
  });
});
