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
 * A change that waits, which a button cancels: the new rescue address its message named, by the
 * address part of its account, or an agent's looser limits or looser send level, by the moment
 * they take effect, so a press never cancels a later change its message did not show. Each cancel
 * is braking: it never loosens anything.
 */
export type WaitingChange =
  | { readonly change: "rescue"; readonly address: string }
  | {
      readonly change: "limits" | "sendLevel";
      readonly agent: ProtocolId<"agent">;
      /** When the change takes effect, in epoch milliseconds, as its message showed it. */
      readonly at: number;
    };

/**
 * A press of a button that cancels a change that waits: under the notice that announced it, or
 * under the reply that shows it, `/status` for a rescue address and `/limits` for looser limits,
 * which the press draws again once it is done.
 */
export interface CancelPress {
  readonly waiting: WaitingChange;
  readonly underView: boolean;
}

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
// The letter in upper case is a button under the reply that shows the change.
const rescuePattern = /^bnf1:p:([rR]):([0-9A-Za-z]{1,55})$/;
// An agent and the change's moment in base 36: at most 9 + 40 + 1 + 11, 61 bytes.
const agentPattern = /^bnf1:p:([lLs]):(agt_[0-9a-f-]{36}):([0-9a-z]{1,11})$/;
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
 * The callback data of a button that cancels a change that waits: `bnf1:p:r:<address>` for the
 * rescue address, `bnf1:p:l:<agent>:<at>` for an agent's looser limits and
 * `bnf1:p:s:<agent>:<at>` for its looser send level, `<at>` the moment they take effect in base
 * 36; the letter in upper case under the reply that shows the change. A rescue address longer than
 * 55 characters, or with any but letters and digits, and a send level under a reply, write data no
 * button may carry: {@link cancelPressOf} refuses it.
 */
export function cancelCallbackData(press: CancelPress): string {
  const { waiting, underView } = press;
  const letter = { rescue: "r", limits: "l", sendLevel: "s" }[waiting.change];
  const shown = underView ? letter.toUpperCase() : letter;
  return waiting.change === "rescue"
    ? `bnf1:p:${shown}:${waiting.address}`
    : `bnf1:p:${shown}:${waiting.agent}:${waiting.at.toString(36)}`;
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

// A moment in base 36 as {@link cancelCallbackData} writes it, with no leading zero.
function momentOf(text: string | undefined): number | undefined {
  const at = text === undefined ? Number.NaN : Number.parseInt(text, 36);
  return Number.isSafeInteger(at) && at.toString(36) === text ? at : undefined;
}

/** The change that waits the data cancels, and where its button sits, or `undefined`. */
export function cancelPressOf(data: string): CancelPress | undefined {
  const rescue = rescuePattern.exec(data);
  if (rescue?.[1] !== undefined && rescue[2] !== undefined) {
    return { waiting: { change: "rescue", address: rescue[2] }, underView: rescue[1] === "R" };
  }
  const found = agentPattern.exec(data);
  const agent = protocolIdSchema("agent").safeParse(found?.[2]);
  const at = momentOf(found?.[3]);
  if (found === null || !agent.success || at === undefined) {
    return undefined;
  }
  const change = found[1] === "s" ? "sendLevel" : "limits";
  return { waiting: { change, agent: agent.data, at }, underView: found[1] === "L" };
}
