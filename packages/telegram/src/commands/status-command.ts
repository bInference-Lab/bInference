import { type AccountRef, accountRefParts } from "@binference/chain";
import type { ResultOf } from "@binference/protocol";
import { callOrSay, type CommandContext } from "./command-context.js";

type EngineStatus = ResultOf<"engine/status">;
type SafetyStatus = ResultOf<"safety/status">;

function engineLines(context: CommandContext, status: EngineStatus): readonly string[] {
  const { words } = context;
  const summary = words("cmd.status.summary", { version: status.version, state: status.state });
  return status.state === "locked" ? [summary, words("cmd.status.locked")] : [summary];
}

// The most agents whose names `/status` reads, as `/agents` reads them.
const agentPage = { limit: 200 } as const;

// Each agent's name by its id. A list the engine refuses leaves every agent named by its id, so
// the status still shows.
async function agentNames(context: CommandContext): Promise<ReadonlyMap<string, string>> {
  const { calls, senderId, signal } = context;
  const listed = await calls.call({ op: "agent/list", args: agentPage, senderId }, { signal });
  return new Map(listed.ok ? listed.value.items.map((agent) => [agent.agent, agent.name]) : []);
}

function agentLines(
  context: CommandContext,
  status: EngineStatus,
  facts: { readonly safety: SafetyStatus; readonly names: ReadonlyMap<string, string> },
): readonly string[] {
  const { words, formatter } = context;
  const { safety, names } = facts;
  if (status.agents.length === 0) {
    return [words("cmd.status.noAgents")];
  }
  return status.agents.flatMap((agent) => {
    // The owner's own freeze, else the breaker's hold, which holds every agent (decision 0441).
    const own = safety.agents?.find((frozen) => frozen.agent === agent.id)?.frozenAt;
    const frozenAt = own ?? safety.breaker?.pulledAt;
    const line = words("cmd.status.agent", {
      agent: names.get(agent.id) ?? agent.id,
      mode: words("cmd.mode", { mode: agent.mode }),
      frozen: frozenAt === undefined ? "no" : "yes",
      when: frozenAt === undefined ? "" : formatter.dateTime(frozenAt),
    });
    // In auto mode, a community plugin (decision 0350) or a listed MCP server (decision 0428)
    // keeps every proposal asking.
    const asks = [
      ...(agent.autoAsks === "plugin" ? [words("cmd.status.autoAsksPlugin")] : []),
      ...(agent.listedMcpOn === true ? [words("cmd.status.autoAsksListedMcp")] : []),
    ];
    return [line, ...asks];
  });
}

function address(account: AccountRef): string {
  return accountRefParts(account).address;
}

// The install's freeze, the rescue under way, and the rescue address with a change that waits.
function safetyLines(context: CommandContext, safety: SafetyStatus): readonly string[] {
  const { words, formatter } = context;
  const { frozenAt, rescue, rescueAddress, pendingRescueAddress, pendingRescueAt, breaker } =
    safety;
  return [
    ...(breaker === undefined
      ? []
      : [words("cmd.status.breaker", { when: formatter.dateTime(breaker.pulledAt) })]),
    ...(frozenAt === undefined
      ? []
      : [words("cmd.status.installFrozen", { when: formatter.dateTime(frozenAt) })]),
    ...(rescue === undefined ? [] : [words("cmd.rescue.underWay", { state: rescue.state })]),
    rescueAddress === undefined
      ? words("cmd.status.noRescueAddress")
      : words("cmd.status.rescueAddress", { address: address(rescueAddress) }),
    ...(pendingRescueAddress === undefined || pendingRescueAt === undefined
      ? []
      : [
          words("cmd.status.pendingRescueAddress", {
            address: address(pendingRescueAddress),
            when: formatter.dateTime(pendingRescueAt),
          }),
        ]),
  ];
}

function healthLine(context: CommandContext, health: EngineStatus["health"]): string {
  const count = (state: string): number => health.filter((signal) => signal.state === state).length;
  const [fail, warn] = [count("fail"), count("warn")];
  return fail + warn === 0
    ? context.words("cmd.status.healthy", { count: health.length })
    : context.words("cmd.status.unhealthy", { fail, warn });
}

/**
 * `/status`: the engine's state and release, a locked engine said so (decision 0104), the
 * breaker's hold (decision 0441) and the install's freeze, each agent by its name with its mode
 * and freeze,
 * the breaker's hold among them, and whether a community plugin keeps its
 * auto mode asking (decision 0350), the rescue under way, the rescue address
 * with a change that waits, and how many health signals fail.
 */
export async function runStatus(context: CommandContext): Promise<void> {
  const status = await callOrSay(context, "engine/status", {});
  const safety = status === undefined ? undefined : await callOrSay(context, "safety/status", {});
  if (status === undefined || safety === undefined) {
    return;
  }
  const names = await agentNames(context);
  const lines = [
    ...engineLines(context, status),
    ...safetyLines(context, safety),
    ...agentLines(context, status, { safety, names }),
    healthLine(context, status.health),
  ];
  await context.say(lines.join("\n"));
}
