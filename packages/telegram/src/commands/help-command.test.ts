import { describe, expect, it } from "vitest";
import { fastCommandNames } from "./command-of.js";
import { helpGroups } from "./help-command.js";
import { menuOf } from "./register-commands.js";
import { startCommandBot } from "./test-command-bot.js";

// Each group's commands as `/help` lists them, under its heading.
function groupText(heading: string, commands: readonly string[]): readonly string[] {
  const menu = new Map(menuOf("en").map(({ command, description }) => [command, description]));
  return ["", heading, ...commands.map((command) => `/${command}: ${menu.get(command) ?? ""}`)];
}

describe("the /help command", () => {
  it("puts each fast command in exactly one group", () => {
    const grouped = helpGroups.flatMap((group) => group.commands);
    expect(grouped.toSorted()).toStrictEqual([...fastCommandNames].toSorted());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  it("lists the commands under four bold headings, one line each with its menu line", async () => {
    const bot = await startCommandBot({});
    await bot.send("/help");
    expect(bot.texts()).toStrictEqual([
      [
        "These commands answer at once, without your agent's model:",
        ...groupText("Money", ["balance", "wallet", "positions", "orders", "spend"]),
        ...groupText("Safety", ["status", "limits", "freeze", "rescue", "cancel", "paper"]),
        ...groupText("Agent", [
          "agents",
          "use",
          "stop",
          "clear",
          "goal",
          "skills",
          "schedules",
          "ai",
        ]),
        ...groupText("Settings", ["lang", "replies", "config", "console", "restart", "help"]),
      ].join("\n"),
    ]);
    expect(bot.marks(0)).toStrictEqual([
      ["bold", "These commands answer at once, without your agent's model:"],
      ["bold", "Money"],
      ["bold", "Safety"],
      ["bold", "Agent"],
      ["bold", "Settings"],
    ]);
  });
});
