import { bpsSchema } from "@binference/core";
import { limitLines } from "@binference/i18n";
import type { LimitChanges, LimitsView, ProtocolId, ResultOf } from "@binference/protocol";
import type { ButtonRows } from "../ingress/bot-calls.js";
import { agentNames } from "./agent-names.js";
import {
  commandCallbackData,
  type HalvableLimit,
  halvableLimits,
  type HalvePress,
} from "./command-callback.schema.js";
import {
  type CallContext,
  callOrSay,
  type CommandContext,
  type PressContext,
} from "./command-context.js";
import { cancelButton } from "./press-buttons.js";
import { blankLine, type ReplyLine } from "./reply-lines.js";

type AgentStatus = ResultOf<"engine/status">["agents"][number];

/**
 * The agent a command or a chat message is for: the one `/use` picked while it is not archived,
 * else the only agent that is not archived (decision 0204). With none, or several and no pick, it
 * says why, and how to pick one, and answers `undefined`.
 */
export async function chooseAgent(context: CallContext): Promise<AgentStatus | undefined> {
  const status = await callOrSay(context, "engine/status", {});
  if (status === undefined) {
    return undefined;
  }
  const { agents } = status;
  const picked = await context.pickedAgent();
  const chosen = agents.find((agent) => agent.id === picked);
  const [only] = agents;
  if (chosen !== undefined || (only !== undefined && agents.length === 1)) {
    return chosen ?? only;
  }
  const ids = agents.map((agent) => agent.id).join(", ");
  await context.sayLines([
    only === undefined
      ? context.line("cmd.agent.none")
      : context.line("cmd.agent.several", { count: agents.length, agents: ids }),
  ]);
  return undefined;
}

/** `/paper`: switches the agent to paper mode, a brake that needs no card (spec 4, section 5). */
export async function runPaper(context: CommandContext): Promise<void> {
  const agent = await chooseAgent(context);
  if (agent === undefined) {
    return;
  }
  const view = await callOrSay(context, "agent/goPaper", { agent: agent.id });
  if (view !== undefined) {
    const key = agent.mode === "paper" ? "cmd.paper.already" : "cmd.paper.done";
    await context.sayLines([context.line(key, { name: view.name })]);
  }
}

function limitsText(context: CommandContext, changes: LimitChanges): readonly ReplyLine[] {
  const display = { formatter: context.formatter, chains: context.chains };
  return limitLines(changes, display).map(({ name, value }) =>
    context.line("cmd.limits.item", { name, value }),
  );
}

const halves: { readonly [L in HalvableLimit]: (limits: LimitsView) => LimitChanges } = {
  perTradeUsdMicros: (limits) => ({ perTradeUsdMicros: limits.perTradeUsdMicros / 2n }),
  rollingDayUsdMicros: (limits) => ({ rollingDayUsdMicros: limits.rollingDayUsdMicros / 2n }),
  slippageRegistryBps: (limits) => ({
    slippageRegistryBps: bpsSchema.parse(Math.floor(limits.slippageRegistryBps / 2)),
  }),
  slippageOtherBps: (limits) => ({
    slippageOtherBps: bpsSchema.parse(Math.floor(limits.slippageOtherBps / 2)),
  }),
};

// A limit already at zero has no half below it, so it has no button.
function isAboveZero(limits: LimitsView, limit: HalvableLimit): boolean {
  return limits[limit] > 0;
}

// The red button that cancels the looser limits that wait, bound to the moment they take effect
// (decision 0474), above a button for each limit to halve; each names the agent the reply shows.
function buttonsOf(context: CommandContext, limits: LimitsView): ButtonRows {
  const { agent, pending } = limits;
  const label = context.words("telegram.notice.cancelLimits");
  const cancel =
    pending === undefined
      ? undefined
      : cancelButton(
          { waiting: { change: "limits", agent, at: pending.effectiveAt }, underView: true },
          label,
        );
  const halving = halvableLimits
    .filter((limit) => isAboveZero(limits, limit))
    .map((limit) => [
      {
        text: context.words("cmd.limits.halve", { limit }),
        data: commandCallbackData({ kind: "halve", limit, agent }),
      },
    ]);
  return [...(cancel === undefined ? [] : [[cancel]]), ...halving];
}

// The agent's name, as `/status` names it; its id when the engine does not list the agents.
async function agentNameOf(context: CommandContext, limits: LimitsView): Promise<string> {
  return (await agentNames(context)).get(limits.agent) ?? limits.agent;
}

function limitsReply(
  context: CommandContext,
  limits: LimitsView,
  agentName: string,
): readonly ReplyLine[] {
  const { pending } = limits;
  const waiting =
    pending === undefined
      ? []
      : [
          blankLine,
          context.line("cmd.limits.pendingHeading", {
            when: context.formatter.dateTime(pending.effectiveAt),
          }),
          ...limitsText(context, pending.changes),
        ];
  const heading = context.heading("cmd.limits.heading", { agent: agentName });
  const lines = [heading, ...limitsText(context, limits), ...waiting];
  return [...lines, blankLine, context.line("cmd.limits.tapToHalve")];
}

/**
 * `/limits`: the agent's limits in effect under its name, the looser ones that wait with their
 * time and a red button that cancels them, and a button for each cap and slippage limit above zero
 * that halves it.
 */
export async function runLimits(context: CommandContext): Promise<void> {
  const agent = await chooseAgent(context);
  if (agent === undefined) {
    return;
  }
  const view = await callOrSay(context, "limit/get", { agent: agent.id });
  if (view !== undefined) {
    const lines = limitsReply(context, view, await agentNameOf(context, view));
    await context.sayLines(lines, { buttons: buttonsOf(context, view) });
  }
}

// What a limit reads now: its name and its value, as `/limits` shows it.
function limitText(context: CommandContext, limits: LimitsView, limit: HalvableLimit) {
  const display = { formatter: context.formatter, chains: context.chains };
  const [line] = limitLines({ [limit]: limits[limit] }, display);
  return { name: line?.name ?? limit, value: line?.value ?? "" };
}

/**
 * Draws the `/limits` a press sits under again for its agent, as they read now, such as after its
 * cancel: the looser limits it showed gone with their button. A refused read is said in the chat,
 * and the pressed button goes.
 */
export async function redrawLimits(
  context: PressContext,
  agent: ProtocolId<"agent">,
): Promise<void> {
  const view = await callOrSay(context, "limit/get", { agent });
  await (view === undefined
    ? context.dropPressedRow()
    : context.editLines(
        limitsReply(context, view, await agentNameOf(context, view)),
        buttonsOf(context, view),
      ));
}

// The agent a halving acts on: the one its reply named, else, for a button sent before replies
// named one, the agent the chat talks to.
async function halvedAgent(
  context: PressContext,
  press: HalvePress,
): Promise<ProtocolId<"agent"> | undefined> {
  return press.agent ?? (await chooseAgent(context))?.id;
}

/**
 * A press of a `/limits` button: halves that limit of the agent its reply names through
 * `limit/set`, which applies a stricter limit at once and announces it (decision 0111), then shows
 * the limits again with their buttons, so another press halves it again. A limit at zero stays as
 * it is.
 */
export async function runHalve(context: PressContext, press: HalvePress): Promise<void> {
  const { limit } = press;
  const agent = await halvedAgent(context, press);
  const before = agent === undefined ? undefined : await callOrSay(context, "limit/get", { agent });
  if (agent === undefined || before === undefined || !isAboveZero(before, limit)) {
    const lowest = before === undefined ? undefined : limitText(context, before, limit);
    await context.answer(lowest && context.words("cmd.limits.lowest", lowest));
    return;
  }
  const changes = halves[limit](before);
  const after = await callOrSay(context, "limit/set", { agent, changes });
  if (after === undefined) {
    await context.answer();
    return;
  }
  const lines = limitsReply(context, after, await agentNameOf(context, after));
  await context.editLines(lines, buttonsOf(context, after));
  await context.answer(context.words("cmd.limits.halved", limitText(context, after, limit)));
}
