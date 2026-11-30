import type { ButtonRows } from "../ingress/bot-calls.js";
import { commandCallbackData, commandCallbackSchema } from "./command-callback.schema.js";
import type { GoPress, PressableCommand, WaitingChange } from "./notice-callback.js";

/** A button whose press the fast commands take: its label, its callback data and its colour. */
export type PressButton = Extract<ButtonRows[number][number], { readonly data: string }>;

/** The words of a message key in the owner's language. */
type Words = (key: string) => string;

/**
 * A button that runs a fast command that changes nothing, as if the owner typed it: for the agent
 * it names, such as a notice's, else for the agent the chat talks to.
 */
export function goButton(go: GoPress, text: string): PressButton {
  return { text, data: commandCallbackData({ kind: "go", ...go }) };
}

/**
 * The red button that cancels a change that waits, or none when its data is not one the fast
 * commands read back, such as a rescue address too long for Telegram's 64 bytes.
 */
export function cancelButton(waiting: WaitingChange, text: string): PressButton | undefined {
  const data = commandCallbackData({ kind: "cancel", waiting });
  return commandCallbackSchema.safeParse(data).success
    ? { text, data, style: "danger" }
    : undefined;
}

/**
 * Rows of buttons that open the views a reply relates to (decision 0475), for the agent the chat
 * talks to, each labelled with its `cmd.go.*` words in the owner's language.
 */
export function goRows(
  words: Words,
  rows: readonly (readonly PressableCommand[])[],
): readonly (readonly PressButton[])[] {
  return rows.map((row) => row.map((command) => goButton({ command }, words(`cmd.go.${command}`))));
}
