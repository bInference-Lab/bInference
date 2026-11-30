import { goalLines, progressNoteLines } from "@binference/i18n";
import { goalCommandOf } from "@binference/protocol";
import { chooseAgent } from "./agent-commands.js";
import { callOrSay, type CommandContext } from "./command-context.js";
import { blankLine, type ReplyLine, textLine } from "./reply-lines.js";

// The goal's lines: its summary in bold, how far it went, and its commands in italics at the end.
function goalReply(lines: readonly string[]): readonly ReplyLine[] {
  if (lines.length < 2) {
    return lines.map((line) => textLine(line));
  }
  const [summary = "", ...rest] = lines;
  const commands = rest.at(-1) ?? "";
  const middle = rest.slice(0, -1).map((line) => textLine(line));
  return [textLine(summary, "heading"), ...middle, blankLine, textLine(commands, "note")];
}

// The progress note apart from the goal, its title in bold.
function noteReply(lines: readonly string[]): readonly ReplyLine[] {
  const [title, ...rest] = lines;
  return title === undefined
    ? []
    : [blankLine, textLine(title, "heading"), ...rest.map((line) => textLine(line))];
}

/**
 * `/goal` (decision 0407): with no words, the chat's goal and progress note, read with `goal/get`;
 * `/goal <objective>` sets the goal with `goal/set`; `/goal pause`, `/goal resume` and `/goal
 * clear` change it with `goal/change`. A change shows as the status line the engine's `chat/goal`
 * push brings, so the command says nothing more once it was taken.
 */
export async function runGoal(context: CommandContext): Promise<void> {
  const agent = await chooseAgent(context);
  if (agent === undefined) {
    return;
  }
  const asked = goalCommandOf(context.args);
  if (asked.ask === "set") {
    await callOrSay(context, "goal/set", { agent: agent.id, objective: asked.objective });
    return;
  }
  if (asked.ask !== "status") {
    await callOrSay(context, "goal/change", { agent: agent.id, action: asked.ask });
    return;
  }
  const read = await callOrSay(context, "goal/get", { agent: agent.id });
  if (read === undefined) {
    return;
  }
  const goal = goalLines(read.goal, context.formatter);
  const note = read.note === undefined ? [] : progressNoteLines(read.note, context.formatter);
  await context.sayLines([...goalReply(goal), ...noteReply(note)]);
}
