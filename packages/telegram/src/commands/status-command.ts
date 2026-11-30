import { type AccountRef, accountRefParts } from "@binference/chain";
import type { ResultOf } from "@binference/protocol";
import type { ButtonRows } from "../ingress/bot-calls.js";
import { agentNames } from "./agent-names.js";
import { callOrSay, type CommandContext, type PressContext } from "./command-context.js";
import type { PressableCommand } from "./notice-callback.js";
import { cancelButton, goRows, type PressButton } from "./press-buttons.js";
import { blankLine, type ReplyLine } from "./reply-lines.js";

type EngineStatus = ResultOf<"engine/status">;
type SafetyStatus = ResultOf<"safety/status">;

// The views `/status` leads to, under it: what the agent holds, then how it is set to trade.
const statusViews: readonly (readonly PressableCommand[])[] = [
  ["balance", "positions", "orders"],
  ["wallet", "limits", "spend"],
];

function engineLines(context: CommandContext, status: EngineStatus): readonly ReplyLine[] {
  const values = { version: status.version, state: status.state };
  const summary = context.heading("cmd.status.summary", values);
  return status.state === "locked" ? [summary, context.line("cmd.status.locked")] : [summary];
}

function agentLines(
  context: CommandContext,
  status: EngineStatus,
  facts: { readonly safety: SafetyStatus; readonly names: ReadonlyMap<string, string> },
): readonly ReplyLine[] {
  const { words, formatter, line } = context;
  const { safety, names } = facts;
  if (status.agents.length === 0) {
    return [line("cmd.status.noAgents")];
  }
  return status.agents.flatMap((agent) => {
    // The owner's own freeze, else the breaker's hold, which holds every agent (decision 0441).
    const own = safety.agents?.find((frozen) => frozen.agent === agent.id)?.frozenAt;
    const frozenAt = own ?? safety.breaker?.pulledAt;
    const agentLine = line("cmd.status.agent", {
      agent: names.get(agent.id) ?? agent.id,
      mode: words("cmd.mode", { mode: agent.mode }),
      frozen: frozenAt === undefined ? "no" : "yes",
      when: frozenAt === undefined ? "" : formatter.dateTime(frozenAt),
    });
    // In auto mode, a community plugin (decision 0350) or a listed MCP server (decision 0428)
    // keeps every proposal asking.
    const asks = [
      ...(agent.autoAsks === "plugin" ? [line("cmd.status.autoAsksPlugin")] : []),
      ...(agent.listedMcpOn === true ? [line("cmd.status.autoAsksListedMcp")] : []),
    ];
    return [agentLine, ...asks];
  });
}

function address(account: AccountRef): string {
  return accountRefParts(account).address;
}

// The button that cancels the rescue address that waits, by its address part, as the rescue
// address's notice carries it (decision 0474); none for an address its data cannot carry.
function rescueCancel(context: CommandContext, safety: SafetyStatus): PressButton | undefined {
  const pending = safety.pendingRescueAddress;
  const label = context.words("telegram.notice.cancelChange");
  return pending === undefined
    ? undefined
    : cancelButton(
        { waiting: { change: "rescue", address: address(pending) }, underView: true },
        label,
      );
}

// A rescue address that waits, with where its cancel is: the button under the status when it has
// one, else the machine.
function pendingLines(
  context: CommandContext,
  safety: SafetyStatus,
  cancel: PressButton | undefined,
): readonly ReplyLine[] {
  const { pendingRescueAddress, pendingRescueAt } = safety;
  if (pendingRescueAddress === undefined || pendingRescueAt === undefined) {
    return [];
  }
  return [
    context.line("cmd.status.pendingRescueAddress", {
      address: address(pendingRescueAddress),
      when: context.formatter.dateTime(pendingRescueAt),
      button: cancel === undefined ? "no" : "yes",
    }),
  ];
}

// The install's freeze, the rescue under way, and the rescue address.
function safetyLines(context: CommandContext, safety: SafetyStatus): readonly ReplyLine[] {
  const { formatter, line } = context;
  const { frozenAt, rescue, rescueAddress, breaker } = safety;
  return [
    ...(breaker === undefined
      ? []
      : [line("cmd.status.breaker", { when: formatter.dateTime(breaker.pulledAt) })]),
    ...(frozenAt === undefined
      ? []
      : [line("cmd.status.installFrozen", { when: formatter.dateTime(frozenAt) })]),
    ...(rescue === undefined ? [] : [line("cmd.rescue.underWay", { state: rescue.state })]),
    rescueAddress === undefined
      ? line("cmd.status.noRescueAddress")
      : line("cmd.status.rescueAddress", { address: address(rescueAddress) }),
  ];
}

function healthLine(context: CommandContext, health: EngineStatus["health"]): ReplyLine {
  const count = (state: string): number => health.filter((signal) => signal.state === state).length;
  const [fail, warn] = [count("fail"), count("warn")];
  return fail + warn === 0
    ? context.line("cmd.status.healthy", { count: health.length })
    : context.line("cmd.status.unhealthy", { fail, warn });
}

/** What `/status` shows: its lines, and its buttons under them. */
interface StatusReply {
  readonly lines: readonly ReplyLine[];
  readonly buttons: ButtonRows;
}

// The status as the engine and the safety state read now; `undefined` once a refused read was said.
async function statusReply(context: CommandContext): Promise<StatusReply | undefined> {
  const status = await callOrSay(context, "engine/status", {});
  const safety = status === undefined ? undefined : await callOrSay(context, "safety/status", {});
  if (status === undefined || safety === undefined) {
    return undefined;
  }
  const names = await agentNames(context);
  const cancel = rescueCancel(context, safety);
  const lines = [
    ...engineLines(context, status),
    blankLine,
    ...safetyLines(context, safety),
    ...pendingLines(context, safety, cancel),
    blankLine,
    ...agentLines(context, status, { safety, names }),
    blankLine,
    healthLine(context, status.health),
  ];
  const buttons: ButtonRows = [
    ...(cancel === undefined ? [] : [[cancel]]),
    ...goRows(context.words, statusViews),
  ];
  return { lines, buttons };
}

/**
 * `/status`: the engine's state and release in bold, a locked engine said so (decision 0104), the
 * breaker's hold (decision 0441) and the install's freeze, the rescue under way, the rescue
 * address with a change that waits, each agent by its name with its mode and freeze, and whether
 * a community plugin keeps its auto mode asking (decision 0350), then how many health signals
 * fail, each part apart. Under it, a red button cancels a rescue address that waits, and two
 * rows open the views it leads to (decision 0475).
 */
export async function runStatus(context: CommandContext): Promise<void> {
  const reply = await statusReply(context);
  if (reply !== undefined) {
    await context.sayLines(reply.lines, { buttons: reply.buttons });
  }
}

/**
 * Draws the `/status` a press sits under again, as it reads now, such as after its cancel: the
 * rescue address change it showed gone with its button. A refused read is said in the chat, and
 * the pressed button goes.
 */
export async function redrawStatus(context: PressContext): Promise<void> {
  const reply = await statusReply(context);
  await (reply === undefined
    ? context.dropPressedRow()
    : context.editLines(reply.lines, reply.buttons));
}
