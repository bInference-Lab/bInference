import { accountRefSchema } from "@binference/chain";
import { ok } from "@binference/core";
import { protocolIdSchema, type ResultOf } from "@binference/protocol";
import { describe, expect, it } from "vitest";
import { startCommandBot } from "./test-command-bot.js";

const agent = protocolIdSchema("agent").parse("agt_0190f1c2-3a4b-7c5d-8e6f-0000000000a1");
const nextAddress = accountRefSchema.parse("fake:1:0x00000000000000000000000000000000000000b2");
const nowMs = Date.UTC(2026, 9, 10, 9, 30, 0);
const warn = `${String.fromCodePoint(0x26a0)}${String.fromCodePoint(0xfe0f)}`;
const status: ResultOf<"engine/status"> = {
  state: "ready",
  version: "2026.10.0",
  protocol: 1,
  frozen: false,
  agents: [{ id: agent, mode: "paper", frozen: false }],
  health: [],
};

/** The last line `/status` shows in Chinese when its health signals read so. */
async function healthShown(health: ResultOf<"engine/status">["health"]) {
  const bot = await startCommandBot(
    {
      "engine/status": async () => Promise.resolve(ok({ ...status, health })),
      "safety/status": async () => Promise.resolve(ok({ frozen: false })),
    },
    { locale: "zh" },
  );
  await bot.send("/status");
  return bot.texts()[0]?.split("\n").at(-1);
}

describe("the /status hub in Chinese", () => {
  it.each([
    [[{ signal: "prices", state: "warn" }], "1 个需要检查"],
    [[{ signal: "prices", state: "fail" }], "1 个信号异常"],
    [
      [
        { signal: "prices", state: "fail" },
        { signal: "wallets", state: "warn" },
      ],
      "1 个信号异常，1 个需要检查",
    ],
  ] as const)("names only the health counts above zero: %j", async (health, counts) => {
    expect(await healthShown(health)).toBe(
      `${warn} 健康状况：${counts}。请在本机运行 binference health。`,
    );
  });

  it("says where to cancel a waiting rescue address, and labels its buttons in Chinese", async () => {
    const pending = { pendingRescueAddress: nextAddress, pendingRescueAt: nowMs };
    const bot = await startCommandBot(
      {
        "engine/status": async () => Promise.resolve(ok(status)),
        "safety/status": async () => Promise.resolve(ok({ frozen: false, ...pending })),
      },
      { locale: "zh" },
    );
    await bot.send("/status");
    expect(bot.texts()[0]?.split("\n")[3]).toBe(
      `${warn} 紧急转出地址将于 2026年10月10日 09:30:00 改为 0x00000000000000000000000000000000000000b2。不是你操作？请点按下方的「取消此更改」，或在本机运行 binference rescue cancel。`,
    );
    expect(bot.marks(0)).toContainEqual(["code", "binference rescue cancel"]);
    const labels = bot.botApi.messages()[0]?.buttons.map((row) => row.map(({ text }) => text));
    expect(labels).toStrictEqual([
      ["取消此更改"],
      ["余额", "持仓", "自动订单"],
      ["钱包", "限额", "模型花费"],
    ]);
  });
});
