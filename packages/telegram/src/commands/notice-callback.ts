import { type ProtocolId, protocolIdSchema } from "@binference/protocol";

/**
 * The fast commands a notice's button may run as if the owner typed them: the ones that change
 * nothing.
 */
export const pressableCommands = [
  "wallet",
  "skills",
  "status",
  "balance",
  "positions",
  "orders",
  "limits",
  "spend",
  "help",
] as const;

/** A fast command a notice's button runs. */
export type PressableCommand = (typeof pressableCommands)[number];

/**
 * A change that waits, which a notice's button cancels: the new rescue address its notice named,
 * by the address part of its account, or an agent's looser limits or looser send level. Each
 * cancel is braking: it never loosens anything.
 */
export type WaitingChange =
  | { readonly change: "rescue"; readonly address: string }
  | { readonly change: "limits" | "sendLevel"; readonly agent: ProtocolId<"agent"> };

/**
 * A fast command a button runs as if the owner typed it: for the agent its notice is about, or
 * for the agent the chat talks to when it names none.
 */
export interface GoPress {
  readonly command: PressableCommand;
  readonly agent?: ProtocolId<"agent">;
}

// A command, and the agent a notice is about: at most 7 + 16 + 1 + 40, 64 bytes.
const goPattern = /^bnf1:g:([a-z]{1,16})(?::(agt_[0-9a-f-]{36}))?$/;
// An address part of letters and digits, at most 55 of them, so the data fits Telegram's 64 bytes:
// a 42-character EVM address and a 44-character Solana one both do.
const rescuePattern = /^bnf1:p:r:([0-9A-Za-z]{1,55})$/;
const agentPattern = /^bnf1:p:([ls]):(agt_[0-9a-f-]{36})$/;
const pressable: ReadonlySet<string> = new Set(pressableCommands);

function isPressable(name: string): name is PressableCommand {
  return pressable.has(name);
}

/**
 * The callback data of a button that runs a fast command: `bnf1:g:<command>`, or
 * `bnf1:g:<command>:<agent>` for the agent a notice is about, at most 64 bytes.
 */
export function goCallbackData(go: GoPress): string {
  return go.agent === undefined ? `bnf1:g:${go.command}` : `bnf1:g:${go.command}:${go.agent}`;
}

/**
 * The callback data of a notice's button that cancels a change that waits: `bnf1:p:r:<address>`
 * for the rescue address, `bnf1:p:l:<agent>` for an agent's looser limits and `bnf1:p:s:<agent>`
 * for its looser send level. A rescue address longer than 55 characters, or with any but letters
 * and digits, writes data no button may carry: {@link waitingChangeOf} refuses it.
 */
export function cancelCallbackData(waiting: WaitingChange): string {
  if (waiting.change === "rescue") {
    return `bnf1:p:r:${waiting.address}`;
  }
  return `bnf1:p:${waiting.change === "limits" ? "l" : "s"}:${waiting.agent}`;
}

/** The fast command the data runs, and for which agent, or `undefined` for data in any other form. */
export function goPressOf(data: string): GoPress | undefined {
  const found = goPattern.exec(data);
  const name = found?.[1];
  if (found === null || name === undefined || !isPressable(name)) {
    return undefined;
  }
  if (found[2] === undefined) {
    return { command: name };
  }
  const agent = protocolIdSchema("agent").safeParse(found[2]);
  return agent.success ? { command: name, agent: agent.data } : undefined;
}

/** The change that waits the data cancels, or `undefined` for data in any other form. */
export function waitingChangeOf(data: string): WaitingChange | undefined {
  const address = rescuePattern.exec(data)?.[1];
  if (address !== undefined) {
    return { change: "rescue", address };
  }
  const found = agentPattern.exec(data);
  const agent = protocolIdSchema("agent").safeParse(found?.[2]);
  if (found === null || !agent.success) {
    return undefined;
  }
  return { change: found[1] === "l" ? "limits" : "sendLevel", agent: agent.data };
}
