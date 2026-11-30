import type { ChainRegistry } from "@binference/chain";
import type { Id } from "@binference/core";
import type { OwnerChatOperation } from "@binference/engine/surfaces";
import type { Formatter, MessageLocale, MessageValues } from "@binference/i18n";
import type { ArgsOf, ProtocolErrorCode, ResultOf } from "@binference/protocol";
import type { RichLine } from "@binference/rich-text";
import type { CardShowing, TelegramCards } from "../cards/create-telegram-cards.js";
import type { ReplySettings } from "../chat/chat-replies-options.js";
import type { ButtonRows } from "../ingress/bot-calls.js";
import type { OwnerCalls } from "../ports.js";
import type { ReplyLine } from "./reply-lines.js";

/** What a fast command runs with: the engine's calls, the cards, and the chat it answers in. */
export interface CommandContext {
  readonly calls: OwnerCalls;
  readonly cards: TelegramCards;
  /** The cards that wait for the owner's answer, oldest first. */
  readonly waiting: (options: { readonly signal: AbortSignal }) => Promise<readonly CardShowing[]>;
  /** The chains whose coins and tokens the replies name. */
  readonly chains: ChainRegistry;
  /** The owner's formatter, as the owner's language and timezone are now. */
  readonly formatter: Formatter;
  /** When the command came, as the engine's clock reads it. */
  readonly nowMs: number;
  /** The owner's timezone now, whose days and months the replies count. */
  readonly timeZone: string;
  /** The text of a message key in the owner's language. */
  readonly words: (key: string, values?: MessageValues) => string;
  /** A message key's line for `sayLines`, in the owner's language: its words and values apart. */
  readonly line: (key: string, values?: MessageValues) => ReplyLine;
  /** A message key's line for `sayLines` as a heading, in bold. */
  readonly heading: (key: string, values?: MessageValues) => ReplyLine;
  /** The numeric Telegram id of the owner who sent the command. */
  readonly senderId: number;
  /** The text after the command's name, such as the agent `/use` names; "" for none. */
  readonly args: string;
  /** The agent `/use` picked for this chat, or `undefined` before any pick (decision 0204). */
  readonly pickedAgent: () => Promise<string | undefined>;
  /** Keeps the agent this chat talks to from now on; `false` before the owner pairs. */
  readonly useAgent: (agent: Id<"agt">) => Promise<boolean>;
  /** The Mini App's HTTPS URL, which `/console` opens; none when no public address is set. */
  readonly miniAppUrl?: string;
  /**
   * Makes a single-use Mini App launch ticket for the owner who sent the command; a secret that
   * goes only into the button's address.
   */
  readonly issueLaunchTicket: () => Promise<string>;
  /** How the agent's replies and the model's reasoning show in this chat now (decision 0377). */
  readonly replies: () => ReplySettings;
  readonly signal: AbortSignal;
  /**
   * Sends text to the chat the command came from, split into messages at line breaks; the last
   * one carries the buttons.
   */
  readonly say: (text: string, options?: SayOptions) => Promise<void>;
  /**
   * Sends lines as Telegram HTML from the fixed tags of `rich-html.ts`, such as an address in
   * `code` the owner taps to copy, split at line breaks; plain text if Telegram cannot parse it.
   */
  readonly sayRich: (lines: readonly RichLine[]) => Promise<void>;
  /**
   * Sends a reply's lines as Telegram HTML, drawn from their pieces (decision 0475): a heading in
   * bold, words between backticks and an address in `code`, a value never as markup. They split
   * into messages at line breaks, the last one carrying the buttons, and go as plain text when
   * Telegram cannot parse them.
   */
  readonly sayLines: (lines: readonly ReplyLine[], options?: SayOptions) => Promise<void>;
  /**
   * Sends an image binference made, such as an address's QR code, as a photo with its caption
   * drawn as `sayRich` draws its lines; the lines go as a message when Telegram refuses the photo.
   */
  readonly sayPhoto: (png: Uint8Array, caption: readonly RichLine[]) => Promise<void>;
}

/** How a reply goes out: the message it answers, and its buttons. */
interface SayOptions {
  readonly replyTo?: number;
  readonly buttons?: ButtonRows;
}

/** A fast command's run: it reads and acts through the context, then answers in the chat. */
export type CommandRun = (context: CommandContext) => Promise<void>;

/** What a press of a fast command's button runs with, besides what the command does. */
export interface PressContext extends CommandContext {
  /** Edits the message the pressed button sits on: its text and its buttons. */
  readonly edit: (text: string, buttons: ButtonRows) => Promise<void>;
  /**
   * Edits the message the pressed button sits on into a reply's lines, drawn as `sayLines` draws
   * them, and its buttons.
   */
  readonly editLines: (lines: readonly ReplyLine[], buttons: ButtonRows) => Promise<void>;
  /**
   * Removes the row of the pressed button from its message, and keeps the text and the other rows,
   * such as `/status`'s views below a cancel; every button when the press did not carry the
   * message's buttons.
   */
  readonly dropPressedRow: () => Promise<void>;
  /** Answers the press: with a short notice, or silently to stop the button's spinner. */
  readonly answer: (notice?: string) => Promise<void>;
  /** The text of a message key in a language, such as the one the owner switches to. */
  readonly wordsIn: (locale: MessageLocale) => (key: string, values?: MessageValues) => string;
}

/** What running an operation for the owner needs: the calls, who asked, and how to answer. */
export type CallContext = Pick<
  CommandContext,
  "calls" | "senderId" | "signal" | "say" | "sayLines" | "words" | "line" | "pickedAgent"
>;

/** Says a refusal in the chat as the error message of its code, a command in it in `code`. */
export async function sayRefusal(context: CallContext, code: ProtocolErrorCode): Promise<void> {
  await context.sayLines([context.line(`error.${code}`)]);
}

/**
 * Runs an operation for the owner and answers its result. A refusal is said in the chat as the
 * error message of its code, and answers `undefined`.
 */
export async function callOrSay<N extends OwnerChatOperation>(
  context: CallContext,
  op: N,
  args: ArgsOf<N>,
): Promise<ResultOf<N> | undefined> {
  const { calls, senderId, signal } = context;
  const answered = await calls.call({ op, args, senderId }, { signal });
  if (answered.ok) {
    return answered.value;
  }
  await sayRefusal(context, answered.error);
  return undefined;
}
