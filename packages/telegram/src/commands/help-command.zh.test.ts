import { describe, expect, it } from "vitest";
import { startCommandBot } from "./test-command-bot.js";

describe("the /help command in Chinese", () => {
  it("names its headings in Chinese, each in bold", async () => {
    const bot = await startCommandBot({}, { locale: "zh" });
    await bot.send("/help");
    expect(bot.marks(0)).toStrictEqual([
      ["bold", "以下命令会立即回答，不经过你的 Agent 的模型："],
      ["bold", "资金"],
      ["bold", "安全"],
      ["bold", "Agent"],
      ["bold", "设置"],
    ]);
    expect(bot.texts()[0]?.split("\n").slice(2, 4)).toStrictEqual([
      "资金",
      "/balance：每个钱包的美元总额和主要持仓",
    ]);
  });
});
