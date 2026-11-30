import type { ChainRegistry } from "@binference/chain";
import type { Clock, Logger, Random, Secret } from "@binference/core";
import type { AnswerCard, EngineOptions, EngineStores, VenueHost } from "@binference/engine";
import { issueLaunchTicket } from "@binference/engine/access";
import type { OwnerImageSource } from "@binference/engine/chat";
import {
  type CardCopyStore,
  type CardShowings,
  createCardPresses,
  createCardShowings,
  createLaunchDraftPresses,
  createOwnerCalls,
  createQuestionPresses,
  type EngineHandlerTable,
  type LaunchDraftDesk,
  type OwnerStore,
} from "@binference/engine/surfaces";
import type { OwnerInfo } from "@binference/protocol";
import {
  type CardAnswers,
  type ChatIntake,
  createChatIntake,
  createChatReplies,
  createFastCommands,
  createNoticeOutbox,
  createTelegramCards,
  createTelegramIngress,
  createTelegramLaunchDrafts,
  createTelegramQuestions,
  createTelegramShellRequests,
  type FastCommands,
  type NoticeTopics,
  type OwnerCalls,
  type OwnerUpdateSink,
  type QuestionAnswers,
  type ReplySettings,
  type TelegramCards,
  type TelegramLaunchDrafts,
  type TelegramIngress,
  type TelegramQuestions,
  type TypingPace,
} from "@binference/telegram";
import type { Api } from "grammy";
import { madeImagesOf } from "./telegram-made-images.js";
import { madeMediaOf } from "./telegram-made-media.js";
import {
  createTelegramRelay,
  type TelegramRelay,
  type TelegramRelayContext,
} from "./telegram-relay.js";
import { sentFilesOf } from "./telegram-sent-files.js";

/** The owner's bot as the engine serves it. */
export interface TelegramParts {
  /** The bot's grammY `Api`, with its token's throttler installed (`createBotThrottlers`). */
  readonly api: Api;
  /** Who owns the install: only the owner's numeric Telegram id counts. */
  readonly owners: OwnerStore;
  /** Where each card version was posted, so every copy can become its receipt. */
  readonly copies: CardCopyStore;
  /**
   * The agents' topics in the owner's chat (decision 0186): whether `telegram.topicsPerAgent` is
   * on now, and where each agent's topic is kept. Left out, every notice goes to the chat itself.
   */
  readonly topics?: NoticeTopics;
  /** How the agent's replies show as `telegram.replies` holds it now; left out, `progress`. */
  readonly replies?: () => ReplySettings;
  /** The bot's token, which also checks the signature of each Mini App launch. */
  readonly botToken: Secret;
  /** The Mini App's HTTPS address, which `/console` opens; none without `remote.publicUrl`. */
  readonly miniAppUrl?: string;
  /** The photos the owner sends the bot, which the runtime reads with `inbox/readImage`. */
  readonly images?: OwnerImageSource;
  /** When the typing indicator last went to each chat, which the intake and the replies share. */
  readonly typingPace?: TypingPace;
}

/**
 * What the bot is joined to: the engine's stores, its answer step, the handlers its fast commands
 * run and the owner's display.
 */
export interface TelegramWiring {
  readonly stores: EngineStores;
  readonly answer: AnswerCard;
  /** The agent's open launch drafts, which the owner starts or drops here (decision 0285). */
  readonly drafts: LaunchDraftDesk;
  /** The engine's handlers and the composition root's, such as `engine/status`. */
  readonly handlers: EngineHandlerTable;
  readonly chains: ChainRegistry;
  /** The chains bridges deliver to, whose explorer a delivered bridge's receipt links to. */
  readonly destinations?: EngineOptions["destinations"];
  /** Which venues declare that their trade calls carry no deadline, for the card's warning. */
  readonly venues: Pick<VenueHost, "hasNoDeadline">;
  /** The owner's language and timezone now, read for each message the bot sends. */
  readonly owner: () => OwnerInfo;
  /** Resolves once every notice published so far is stored, so the outbox holds it. */
  readonly stored: () => Promise<void>;
  /** Hears the numeric Telegram id of an owner a new pairing replaced. */
  readonly ownerReplaced: (userId: number) => void;
  readonly clock: Clock;
  /** Makes the Mini App's launch tickets. */
  readonly random: Random;
  readonly logger: Logger;
  /** Whether the engine is locked now, which a card's `locked` auto mode line reads. */
  readonly isLocked?: () => boolean;
}

/** The owner's bot joined to the engine: its cards, where its updates come in, and the relay. */
export interface ComposedTelegram extends TelegramRelay {
  readonly cards: TelegramCards;
  /** The engine's side of each press: the owner's only, stored before Telegram hears back. */
  readonly answers: CardAnswers;
  /** The agent's questions with their buttons, whose presses the engine answers. */
  readonly questions: TelegramQuestions;
  /** The engine's side of each press of a question's button: the owner's only, stored first. */
  readonly questionAnswers: QuestionAnswers;
  /** The agent's launch drafts with Start launch and Drop, whose presses the engine answers. */
  readonly drafts: TelegramLaunchDrafts;
  /** The engine's side of the fast commands: each operation runs for the owner alone. */
  readonly calls: OwnerCalls;
  /** The owner's fast commands; whoever starts the bot registers their menu. */
  readonly commands: FastCommands;
  /** Where the bot's updates come in: long polling and a webhook relay both feed it. */
  readonly ingress: TelegramIngress;
  /** The owner's messages to the agent, batched and posted with `chat/post`. */
  readonly chat: ChatIntake;
}

interface Call {
  readonly signal: AbortSignal;
}

/** The owner's language and timezone now. */
type OwnerDisplay = () => { readonly locale: OwnerInfo["locale"]; readonly timeZone: string };

// The owner's numeric Telegram id, read for each press and command.
function answersOwner(parts: TelegramParts) {
  return async (call: Call): Promise<number | undefined> => (await parts.owners.get(call))?.userId;
}

// `/console`'s launch tickets, kept as hashes in the engine's access store.
function launchTicketsOf(wiring: TelegramWiring) {
  const { stores, clock, random } = wiring;
  return async (request: { readonly userId: number; readonly signal: AbortSignal }) =>
    issueLaunchTicket({ access: stores.access, clock, random }, request);
}

// The line to the owner's chat: the cards, the notices from the outbox, the agent's replies and
// its questions.
function relayOf(
  parts: TelegramParts,
  wiring: TelegramWiring,
  chat: Pick<TelegramRelayContext, "showings" | "cards"> & {
    readonly display: OwnerDisplay;
    /** The agent's questions, launch drafts and shell requests, each with its buttons. */
    readonly buttons: readonly TelegramQuestions[];
  },
): TelegramRelay {
  const { clock, logger, chains } = wiring;
  const { showings, cards, display, buttons } = chat;
  const { notices, agents } = wiring.stores;
  const outbox = createNoticeOutbox({ ...parts, notices, agents, chains, display, clock, logger });
  const agentNames = agentNamesOf(wiring, { active: true });
  const calls = createOwnerCalls({ handlers: wiring.handlers, ownerId: answersOwner(parts) });
  const madeImage = madeImagesOf(calls, answersOwner(parts));
  const sentFile = sentFilesOf(calls, answersOwner(parts));
  const media = madeMediaOf(calls, answersOwner(parts));
  const shownFiles = { madeImage, sentFile, media };
  const replyParts = { ...parts, clock, logger, display, agentNames, ...shownFiles };
  const replies = createChatReplies(replyParts);
  const shown = {
    ...replies,
    show: async (...args: Parameters<typeof replies.show>) => {
      await replies.show(...args);
      for (const each of buttons) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- each shows in the order of the pushes
        await each.show(...args);
      }
    },
  };
  const { stored } = wiring;
  return createTelegramRelay({ showings, cards, outbox, chat: shown, stored, clock, logger });
}

// Each agent's name, by its id, as the owner named it: every agent's, or those not archived.
function agentNamesOf(wiring: TelegramWiring, which: { readonly active: boolean }) {
  return async (call: Call): Promise<ReadonlyMap<string, string>> => {
    const agents = await wiring.stores.agents.list(call);
    const kept = which.active ? agents.filter((agent) => agent.archivedAtMs === undefined) : agents;
    return new Map(kept.map((agent) => [agent.id, agent.name]));
  };
}

// The owner's language and timezone as config.json5 holds them now.
function displayOf(wiring: TelegramWiring): OwnerDisplay {
  return () => {
    const { locale, timezone } = wiring.owner();
    return { locale, timeZone: timezone };
  };
}

// A fast command and its buttons are answered here, a press of a question's, a launch draft's or a
// shell request's button goes to them, a card's press goes to the cards, and any other message
// goes to the agent.
function ownerUpdateSink(to: {
  readonly commands: FastCommands;
  readonly buttons: readonly TelegramQuestions[];
  readonly cards: TelegramCards;
  readonly chat: ChatIntake;
}): OwnerUpdateSink {
  return async (update, call) => {
    if (update.kind !== "callback") {
      if (!(await to.commands.answer(update, call))) {
        await to.chat.take(update, call);
      }
      return;
    }
    let taken = await to.commands.press(update, call);
    for (const each of to.buttons) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- the first that takes the press answers it
      taken = taken || (await each.press(update, call));
    }
    if (!taken) {
      await to.cards.press(update, call);
    }
  };
}

// The owner's fast commands, which run their operations through `calls`.
function commandsOf(
  parts: TelegramParts,
  wiring: TelegramWiring,
  given: {
    readonly calls: OwnerCalls;
    readonly cards: TelegramCards;
    readonly showings: Pick<ReturnType<typeof createCardShowings>, "waiting">;
    readonly display: OwnerDisplay;
  },
): FastCommands {
  const { calls, cards, showings, display } = given;
  return createFastCommands({
    api: parts.api,
    calls,
    owners: parts.owners,
    cards,
    waiting: async (call) => showings.waiting(call),
    chains: wiring.chains,
    display,
    ...(parts.miniAppUrl === undefined ? {} : { miniAppUrl: parts.miniAppUrl }),
    ...(parts.replies === undefined ? {} : { replies: parts.replies }),
    issueLaunchTicket: launchTicketsOf(wiring),
    clock: wiring.clock,
    logger: wiring.logger,
  });
}

// The agent's questions in the owner's chat, whose presses the engine answers through `calls`.
function questionsOf(
  parts: TelegramParts,
  wiring: TelegramWiring,
  given: { readonly calls: OwnerCalls; readonly display: OwnerDisplay },
) {
  const { stores, logger } = wiring;
  const { calls, display } = given;
  const questionAnswers = createQuestionPresses({
    questions: stores.questions,
    calls,
    ownerId: answersOwner(parts),
  });
  const questions = createTelegramQuestions({
    ...parts,
    questions: stores.questions,
    answers: questionAnswers,
    agentNames: agentNamesOf(wiring, { active: false }),
    clock: wiring.clock,
    logger,
    display,
  });
  return { questions, questionAnswers };
}

// The agent's launch drafts in the owner's chat, whose Start and Drop the engine's desk answers for
// the owner's numeric Telegram id alone (decision 0285).
function draftsOf(parts: TelegramParts, wiring: TelegramWiring, display: OwnerDisplay) {
  const answers = createLaunchDraftPresses({ desk: wiring.drafts });
  return createTelegramLaunchDrafts({
    api: parts.api,
    owners: parts.owners,
    drafts: wiring.drafts,
    answers,
    logger: wiring.logger,
    display,
  });
}

// The agent's shell requests in the owner's chat, whose answers run for the owner alone (decision
// 0409).
function shellRequestsOf(
  parts: TelegramParts,
  wiring: TelegramWiring,
  given: { readonly calls: OwnerCalls; readonly display: OwnerDisplay },
) {
  const { calls, display } = given;
  return createTelegramShellRequests({
    ...parts,
    answer: async ({ request, answer, presserId }, call) =>
      calls.call({ op: "shell/answer", args: { request, answer }, senderId: presserId }, call),
    agentNames: agentNamesOf(wiring, { active: false }),
    logger: wiring.logger,
    display,
  });
}

// The cards the bot shows and their receipts, as the engine draws them, a delivered bridge's linked
// to the explorer of the chain it delivered on, each below what its card confirmed.
function showingsOf(wiring: TelegramWiring): CardShowings {
  const { stores, chains, destinations, venues, isLocked, logger } = wiring;
  const locked = isLocked === undefined ? {} : { isLocked };
  return createCardShowings({ ...stores, chains, destinations, venues, logger, ...locked });
}

/**
 * Joins the owner's bot to the engine: cards whose presses the engine answers (the owner's
 * numeric Telegram id only, stored before Telegram hears back), the ingress that hands the
 * owner's presses to them, and the relay that shows each new card version in the owner's chat,
 * sends the notices from the outbox once started (decision 0133) and shows the agent's replies.
 * The owner's messages that are not fast commands go to the agent with `chat/post`.
 */
export function composeTelegram(parts: TelegramParts, wiring: TelegramWiring): ComposedTelegram {
  const { stores, logger } = wiring;
  const display = displayOf(wiring);
  const showings = showingsOf(wiring);
  const answers = createCardPresses({
    intents: stores.intents,
    answer: wiring.answer,
    ownerId: answersOwner(parts),
    showings,
  });
  const cards = createTelegramCards({ ...parts, answers, clock: wiring.clock, logger, display });
  const calls = createOwnerCalls({ handlers: wiring.handlers, ownerId: answersOwner(parts) });
  const commands = commandsOf(parts, wiring, { calls, cards, showings, display });
  const { questions, questionAnswers } = questionsOf(parts, wiring, { calls, display });
  const drafts = draftsOf(parts, wiring, display);
  const shell = shellRequestsOf(parts, wiring, { calls, display });
  const buttons = [questions, drafts, shell];
  const relay = relayOf(parts, wiring, { showings, cards, display, buttons });
  const chat = createChatIntake({ ...parts, calls, clock: wiring.clock, logger, display });
  const ingress = createTelegramIngress({
    api: parts.api,
    stores: { inbox: stores.inbox, access: stores.access, owners: parts.owners },
    clock: wiring.clock,
    logger,
    display,
    onOwnerUpdate: ownerUpdateSink({ commands, buttons, cards, chat }),
    onOwnerPaired: () => relay.paired(),
    // The replaced owner's sessions end before the bot says a word to anyone.
    onOwnerReplaced: (replaced) => wiring.ownerReplaced(replaced.userId),
  });
  return {
    cards,
    answers,
    questions,
    questionAnswers,
    drafts,
    calls,
    commands,
    ingress,
    chat,
    ...relay,
    async close() {
      await chat.close();
      await relay.close();
    },
  };
}
