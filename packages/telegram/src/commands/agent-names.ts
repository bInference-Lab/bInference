import type { CommandContext } from "./command-context.js";

// The most agents whose names a reply reads, as `/agents` reads them.
const agentPage = { limit: 200 } as const;

/**
 * Each agent's name by its id, through `agent/list`. A list the engine refuses answers no name, so
 * a reply names each agent by its id and still shows.
 */
export async function agentNames(
  context: Pick<CommandContext, "calls" | "senderId" | "signal">,
): Promise<ReadonlyMap<string, string>> {
  const { calls, senderId, signal } = context;
  const listed = await calls.call({ op: "agent/list", args: agentPage, senderId }, { signal });
  return new Map(listed.ok ? listed.value.items.map((agent) => [agent.agent, agent.name]) : []);
}
