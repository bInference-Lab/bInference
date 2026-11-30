import type { Notice } from "@binference/engine/surfaces";
import type { Formatter } from "@binference/i18n";
import { type ProtocolId, protocolIdSchema } from "@binference/protocol";
import { commandCallbackData, commandCallbackSchema } from "../commands/command-callback.schema.js";
import type { GoPress, PressableCommand, WaitingChange } from "../commands/notice-callback.js";
import type { ButtonRows } from "../ingress/bot-calls.js";

/** One button a notice carries. */
type NoticeButton = Extract<ButtonRows[number][number], { readonly data: string }>;

/** The words of a message key in the owner's language. */
type Words = (key: string) => string;

type ButtonOf = (words: Words, notice: Notice) => NoticeButton | undefined;

function cancelButton(waiting: WaitingChange, text: string): NoticeButton {
  const data = commandCallbackData({ kind: "cancel", waiting });
  return { text, data, style: "danger" };
}

function goButton(go: GoPress, text: string): NoticeButton {
  return { text, data: commandCallbackData({ kind: "go", ...go }) };
}

// The agent a notice is about, which its buttons act on, or none.
function agentOf(notice: Notice): ProtocolId<"agent"> | undefined {
  const agent = protocolIdSchema("agent").safeParse(notice.agent);
  return agent.success ? agent.data : undefined;
}

// A command for the notice's agent, so a press on a notice about one agent never shows another's.
function goFor(notice: Notice, command: PressableCommand): GoPress {
  const agent = agentOf(notice);
  return agent === undefined ? { command } : { command, agent };
}

// A looser limit or send level that waits, named by its notice's agent: a change made now has
// nothing to cancel.
function cancelWaiting(change: "limits" | "sendLevel", label: string): ButtonOf {
  return (words, notice) => {
    const agent = agentOf(notice);
    return notice.values["pending"] === "yes" && agent !== undefined
      ? cancelButton({ change, agent }, words(label))
      : undefined;
  };
}

// The new rescue address the notice names, by the address part of its account, so a press cancels
// that address alone and never one that waits after it.
function cancelRescue(words: Words, notice: Notice): NoticeButton | undefined {
  const address = notice.values["address"];
  return address === undefined
    ? undefined
    : cancelButton({ change: "rescue", address }, words("telegram.notice.cancelChange"));
}

function review(words: Words, notice: Notice): NoticeButton {
  const go = goFor(notice, "skills");
  return { ...goButton(go, words("telegram.notice.review")), style: "primary" };
}

// The button of each notice that asks the owner to act, by its key.
const buttons: Readonly<Record<string, ButtonOf>> = {
  "notice.rescueAddress": cancelRescue,
  "notice.limitChange": cancelWaiting("limits", "telegram.notice.cancelLimits"),
  "notice.sendLevel": cancelWaiting("sendLevel", "telegram.notice.cancelChange"),
  "notice.lowGas": (words, notice) =>
    goButton(goFor(notice, "wallet"), words("telegram.notice.depositAddress")),
  "notice.skillProposed": review,
  "notice.skillHeld": review,
};

/**
 * The buttons of a notice that asks the owner to act, in one row, or none: a new rescue address,
 * a looser limit or a looser send level that waits gets the button that cancels it; a low balance
 * for network fees gets the one that shows the deposit address (`/wallet`); a skill to review gets
 * the one that opens `/skills`, each for the agent the notice is about, not the one the chat talks
 * to. Every label is in the owner's language. A button whose data the
 * fast commands would not read back, such as a rescue address too long for Telegram's 64 bytes,
 * is left out.
 */
export function noticeButtons(notice: Notice, formatter: Formatter): ButtonRows {
  // oxlint-disable-next-line eslint/no-restricted-properties -- the formatter's message method picks i18n text by key; no error message is read
  const words: Words = (key) => formatter.message(key);
  const button = buttons[notice.key]?.(words, notice);
  const isRead = button !== undefined && commandCallbackSchema.safeParse(button.data).success;
  return button !== undefined && isRead ? [[button]] : [];
}
