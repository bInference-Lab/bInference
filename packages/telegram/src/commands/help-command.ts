import type { CommandContext } from "./command-context.js";
import type { FastCommandName } from "./command-of.js";
import { blankLine, type ReplyLine } from "./reply-lines.js";

/** A group of `/help`: its heading's message key, and its commands in the order they show. */
interface HelpGroup {
  readonly heading: string;
  readonly commands: readonly FastCommandName[];
}

/**
 * The groups `/help` lists the fast commands in (decision 0475): what the agent holds, what keeps
 * it safe, the agent itself, and binference's settings. Each fast command sits in one group.
 */
export const helpGroups: readonly HelpGroup[] = [
  { heading: "cmd.help.money", commands: ["balance", "wallet", "positions", "orders", "spend"] },
  {
    heading: "cmd.help.safety",
    commands: ["status", "limits", "freeze", "rescue", "cancel", "paper"],
  },
  {
    heading: "cmd.help.agent",
    commands: ["agents", "use", "stop", "clear", "goal", "skills", "schedules", "ai"],
  },
  {
    heading: "cmd.help.settings",
    commands: ["lang", "replies", "config", "console", "restart", "help"],
  },
];

function groupLines(context: CommandContext, group: HelpGroup): readonly ReplyLine[] {
  const items = group.commands.map((command) =>
    context.line("cmd.help.item", { command, description: context.words(`cmd.menu.${command}`) }),
  );
  return [blankLine, context.heading(group.heading), ...items];
}

/**
 * `/help`: the fast commands under four bold headings, one line each with its menu line. A
 * command stays plain text, so Telegram keeps it tappable.
 */
export async function runHelp(context: CommandContext): Promise<void> {
  const groups = helpGroups.flatMap((group) => groupLines(context, group));
  await context.sayLines([context.heading("cmd.help.heading"), ...groups]);
}
