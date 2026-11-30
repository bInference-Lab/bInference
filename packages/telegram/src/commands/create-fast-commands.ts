import type { ChainRegistry } from "@binference/chain";
import { BinferenceError, type Clock, type Logger } from "@binference/core";
import type { OwnerStore } from "@binference/engine/surfaces";
import type { MessageLocale, MessageValues } from "@binference/i18n";
import type { Api } from "grammy";
import type { CardShowing, TelegramCards } from "../cards/create-telegram-cards.js";
import type { ReplySettings } from "../chat/chat-replies-options.js";
import { createOwnerFormatters, type OwnerFormatters } from "../format/owner-formatters.js";
import { type BotCalls, type ButtonRows, createBotCalls } from "../ingress/bot-calls.js";
import type { ReplyTarget } from "../ingress/decide-update.js";
import type { OwnerCalls } from "../ports.js";
import type { ButtonPress, ChatPost } from "../updates/chat-update.schema.js";
import { runHalve, runLimits, runPaper } from "./agent-commands.js";
import { runAi, runPickModel } from "./ai-command.js";
import { runCancelWaiting } from "./cancel-waiting.js";
import { runAgents, runClear, runSchedules, runStop, runUse } from "./chat-commands.js";
import { type CommandCallback, commandCallbackSchema } from "./command-callback.schema.js";
import type { CommandContext, CommandRun, PressContext } from "./command-context.js";
import { commandArgs, commandOf, type FastCommandName } from "./command-of.js";
import { runConfig, runRestart } from "./config-command.js";
import { runConsole } from "./console-command.js";
import { runGoal } from "./goal-command.js";
import { runHelp } from "./help-command.js";
import { runLang, runLanguage } from "./lang-command.js";
import type { GoPress } from "./notice-callback.js";
import { runOrders } from "./orders-command.js";
import { runBalance } from "./portfolio-commands.js";
import { runPositions } from "./positions-command.js";
import { registerCommands } from "./register-commands.js";
import { runReplies, runReplyChoice } from "./replies-command.js";
import { replyRichLines } from "./reply-lines.js";
import { runCancel, runFreeze, runRescue } from "./safety-commands.js";
import { runSkillChoice, runSkills } from "./skills-command.js";
import { runSpend } from "./spend-command.js";
import { runStatus } from "./status-command.js";
import { runWallet } from "./wallet-command.js";

/** The owner's fast commands in Telegram: answered by the engine's code, never by a model. */
export interface FastCommands {
  /**
   * Answers the owner's post when it is a fast command the owner typed, and resolves `true` once
   * the reply is sent; resolves `false` for any other post, which it leaves alone. A refusal is
   * answered with its error message; a fault Telegram may get over rejects, so the update is
   * handled again.
   */
  answer(post: ChatPost, options: { readonly signal: AbortSignal }): Promise<boolean>;
  /**
   * Takes the owner's press of a fast command's button, such as a `/limits` button that halves a
   * limit, and resolves `true` once it is answered; resolves `false` for data in any other form,
   * such as a card button's, which it leaves alone.
   */
  press(press: ButtonPress, options: { readonly signal: AbortSignal }): Promise<boolean>;
  /**
   * Registers the commands' menu with `setMyCommands`, and the bot's description and short
   * description, in English and Chinese.
   */
  register(options: { readonly signal: AbortSignal }): Promise<void>;
}

/** What {@link createFastCommands} needs. */
export interface FastCommandsOptions {
  /** The bot's grammY `Api`, with the token's throttler installed. */
  readonly api: Api;
  /** The engine's side: runs each operation for the owner alone. */
  readonly calls: OwnerCalls;
  /** The paired owner, with the agent `/use` picked for the chat (decision 0204). */
  readonly owners: Pick<OwnerStore, "get" | "useAgent">;
  readonly cards: TelegramCards;
  /** The cards that wait for the owner's answer, oldest first (`CardShowings.waiting`). */
  readonly waiting: (options: { readonly signal: AbortSignal }) => Promise<readonly CardShowing[]>;
  readonly chains: ChainRegistry;
  /** The owner's language and timezone as they are now, read for each command. */
  readonly display: () => { readonly locale: MessageLocale; readonly timeZone: string };
  /**
   * The Mini App's address, `/mini` on the HTTPS origin the owner publishes the engine's port at;
   * without one, `/console` says how to set it.
   */
  readonly miniAppUrl?: string;
  /**
   * Makes a single-use Mini App launch ticket for a Telegram user and keeps only its hash
   * (`issueLaunchTicket` of `@binference/engine/access`).
   */
  readonly issueLaunchTicket: (request: {
    readonly userId: number;
    readonly signal: AbortSignal;
  }) => Promise<string>;
  /** The time now, which `/spend` counts the owner's day and month from. */
  readonly clock: Clock;
  readonly logger: Logger;
  /** How replies show in the chat now, which `/replies` names; left out, the defaults. */
  readonly replies?: () => ReplySettings;
}

const runs: Readonly<Record<FastCommandName, CommandRun>> = {
  balance: runBalance,
  wallet: runWallet,
  positions: runPositions,
  orders: runOrders,
  cancel: runCancel,
  freeze: runFreeze,
  rescue: runRescue,
  paper: runPaper,
  agents: runAgents,
  use: runUse,
  status: runStatus,
  limits: runLimits,
  spend: runSpend,
  ai: runAi,
  stop: runStop,
  clear: runClear,
  goal: runGoal,
  skills: runSkills,
  schedules: runSchedules,
  console: runConsole,
  replies: runReplies,
  config: runConfig,
  restart: runRestart,
  lang: runLang,
  help: runHelp,
};

function targetOf(post: ChatPost): ReplyTarget {
  return {
    chatId: post.chatId,
    ...(post.threadId === undefined ? {} : { threadId: post.threadId }),
  };
}

// A fault Telegram or the store may get over leaves the update for the next pass; any other is
// logged by its code and answered with the internal error's message.
async function runCaught(run: CommandRun, context: CommandContext, logger: Logger): Promise<void> {
  try {
    await run(context);
  } catch (error) {
    context.signal.throwIfAborted();
    if (error instanceof BinferenceError && error.retryable) {
      throw error;
    }
    const errorCode = error instanceof BinferenceError ? error.code : "unexpected";
    logger.error("telegram.command_failed", { errorCode });
    await context.sayLines([context.line("error.internal.error")]);
  }
}

/** Where a command answers: the chat and topic, who asked, and what followed the command. */
interface Asker {
  readonly target: ReplyTarget;
  readonly senderId: number;
  readonly signal: AbortSignal;
  readonly args?: string;
}

/** What every command's context is made from: the options, the bot's calls and the formatters. */
interface Parts {
  readonly options: FastCommandsOptions;
  readonly bot: BotCalls;
  readonly formatters: OwnerFormatters;
}

// The rows a press leaves on its message: every row but the one holding the pressed button, or none
// when the press did not carry the message's buttons.
function rowsLeftAfter(press: ButtonPress): ButtonRows {
  const isPressed = (button: ButtonRows[number][number]) =>
    "data" in button && button.data === press.data;
  return (press.keyboard ?? []).filter((row) => !row.some(isPressed));
}

function contextOf(parts: Parts, asker: Asker): CommandContext {
  const { options, bot } = parts;
  const { calls, cards, waiting, chains } = options;
  const display = options.display();
  const formatter = parts.formatters(display);
  const { target, senderId, signal } = asker;
  const { owners } = options;
  return {
    nowMs: options.clock.now(),
    timeZone: display.timeZone,
    calls,
    cards,
    waiting,
    chains,
    formatter,
    // oxlint-disable-next-line eslint/no-restricted-properties -- the formatter's message method picks i18n text by key; no error message is read
    words: (key: string, values?: MessageValues) => formatter.message(key, values),
    line: (key, values) => ({ pieces: formatter.pieces(key, values) }),
    heading: (key, values) => ({ pieces: formatter.pieces(key, values), look: "heading" }),
    senderId,
    args: asker.args ?? "",
    pickedAgent: async () => (await owners.get({ signal }))?.agentId,
    useAgent: async (agent) => owners.useAgent(agent, { signal }),
    ...(options.miniAppUrl === undefined ? {} : { miniAppUrl: options.miniAppUrl }),
    issueLaunchTicket: async () => options.issueLaunchTicket({ userId: senderId, signal }),
    replies: () => options.replies?.() ?? { stream: "progress" },
    signal,
    say: async (text, sayOptions) => bot.say(target, text, { signal, ...sayOptions }),
    sayRich: async (lines) => bot.sayRich(target, lines, { signal }),
    sayLines: async (lines, sayOptions) =>
      bot.sayRich(target, replyRichLines(lines, formatter), { signal, ...sayOptions }),
    sayPhoto: async (png, caption) => bot.sayPhoto(target, { png, caption }, { signal }),
  };
}

function pressContextOf(
  parts: Parts,
  pressed: { readonly press: ButtonPress; readonly chatId: number; readonly messageId: number },
  signal: AbortSignal,
): PressContext {
  const { bot } = parts;
  const { press, chatId, messageId } = pressed;
  // A reply goes to the topic thread the pressed message sits in, as a command's reply does.
  const thread = press.threadId === undefined ? {} : { threadId: press.threadId };
  const asker = { target: { chatId, ...thread }, senderId: press.sender.id, signal };
  const context = contextOf(parts, asker);
  return {
    ...context,
    edit: async (text, buttons) => bot.edit({ chatId, messageId }, text, { signal, buttons }),
    editLines: async (lines, buttons) =>
      bot.editRich({ chatId, messageId }, replyRichLines(lines, context.formatter), {
        signal,
        buttons,
      }),
    dropPressedRow: async () =>
      bot.editButtons({ chatId, messageId }, rowsLeftAfter(press), { signal }),
    answer: async (notice) => bot.answer(press.callbackId, notice, { signal }),
    wordsIn: (locale) => {
      const formatter = parts.formatters({ ...parts.options.display(), locale });
      // oxlint-disable-next-line eslint/no-restricted-properties -- the formatter's message method picks i18n text by key; no error message is read
      return (key, values) => formatter.message(key, values);
    },
  };
}

// A notice's button runs its command as if the owner typed it, for the agent the notice is about
// when it names one: the reply goes as new messages, and the notice keeps its buttons.
async function runPressedCommand(context: PressContext, go: GoPress): Promise<void> {
  const { agent } = go;
  const forAgent =
    agent === undefined ? context : { ...context, pickedAgent: async () => Promise.resolve(agent) };
  await runs[go.command](forAgent);
  await context.answer();
}

async function runPress(context: PressContext, data: CommandCallback): Promise<void> {
  switch (data.kind) {
    case "skill":
      return runSkillChoice(context, data.choice);
    case "model":
      return runPickModel(context, data.digest);
    case "replies":
      return runReplyChoice(context, data.choice);
    case "halve":
      return runHalve(context, data);
    case "language":
      return runLanguage(context, data.locale);
    case "go":
      return runPressedCommand(context, data);
    case "cancel":
      return runCancelWaiting(context, data);
  }
}

/**
 * Creates the owner's fast commands (spec 4, section 5). Each runs the engine's operations as the
 * owner on Telegram through `calls` and answers in the chat it came from, in the owner's language,
 * split at line breaks into messages Telegram takes. No command reaches the agent's model.
 */
export function createFastCommands(options: FastCommandsOptions): FastCommands {
  const { logger, api } = options;
  const formatters = createOwnerFormatters();
  const parts = { options, bot: createBotCalls(api), formatters };
  return {
    async answer(post, { signal }) {
      const command = commandOf(post);
      const senderId = post.sender?.id;
      if (command === undefined || senderId === undefined) {
        return false;
      }
      const asker = { target: targetOf(post), senderId, signal, args: commandArgs(post) };
      const context = contextOf(parts, asker);
      await runCaught(runs[command], context, logger);
      return true;
    },
    async press(pressed, { signal }) {
      const callback = commandCallbackSchema.safeParse(pressed.data ?? "");
      const { chatId, messageId } = pressed;
      if (!callback.success || chatId === undefined || messageId === undefined) {
        return false;
      }
      const context = pressContextOf(parts, { press: pressed, chatId, messageId }, signal);
      await runCaught(async () => runPress(context, callback.data), context, logger);
      return true;
    },
    register: async ({ signal }) => registerCommands(options.api, { signal }),
  };
}
