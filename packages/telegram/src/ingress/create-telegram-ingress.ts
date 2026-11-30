import {
  BinferenceError,
  type Clock,
  type JsonValue,
  type Logger,
  replaceNulDeep,
  valueNestsDeeperThan,
} from "@binference/core";
import type { AccessStore, InboxDraft, InboxEntry, InboxStore } from "@binference/engine";
import type { OwnerBinding, OwnerStore } from "@binference/engine/surfaces";
import type { Formatter, MessageLocale } from "@binference/i18n";
import type { Api } from "grammy";
import type { PressableCommand } from "../commands/notice-callback.js";
import { goRows } from "../commands/press-buttons.js";
import { createOwnerFormatters } from "../format/owner-formatters.js";
import { linesOfRuns, pieceRuns } from "../format/piece-runs.js";
import { screenUpdate } from "../screening/screen-update.js";
import { type ChatUpdate, chatUpdateSchema } from "../updates/chat-update.schema.js";
import type { OwnerUpdateSink } from "./act-on-update.js";
import { createBotCalls } from "./bot-calls.js";
import type { ReplyTarget } from "./decide-update.js";
import { type EntryContext, type EntryOutcome, handleEntry } from "./handle-entry.js";

/**
 * Where Telegram updates come in. Long polling and a webhook relay both feed it, and acknowledge
 * an update to Telegram only after {@link UpdateIntake.receive} resolves.
 */
export interface UpdateIntake {
  /**
   * Screens one update as the Bot API sent it and stores it; resolves once it is stored. Rejects
   * when it cannot be stored, so the update stays unacknowledged and comes again.
   */
  receive(update: JsonValue, options: { readonly signal: AbortSignal }): Promise<void>;
}

/** The Telegram ingress: stores each update before it is acknowledged, then handles it. */
export interface TelegramIngress extends UpdateIntake {
  /** Handles the stored updates not handled yet, oldest first: what a restart resumes. */
  resume(options: { readonly signal: AbortSignal }): Promise<void>;
}

/** The stores the ingress writes. */
export interface IngressStores {
  readonly inbox: InboxStore;
  /** Holds the start codes {@link issueStartCode} issued. */
  readonly access: AccessStore;
  readonly owners: OwnerStore;
}

/** What {@link createTelegramIngress} needs. */
export interface TelegramIngressOptions {
  /** The bot's grammY `Api`; the ingress sends replies and deletes messages through it. */
  readonly api: Api;
  readonly stores: IngressStores;
  readonly clock: Clock;
  readonly logger: Logger;
  /**
   * The owner's language and timezone as they are now, read for each reply. Without a language, a
   * sender's Telegram language decides: `zh` and its variants mean Chinese.
   */
  readonly display: () => { readonly locale?: MessageLocale; readonly timeZone: string };
  /** Takes the owner's messages and button presses. */
  readonly onOwnerUpdate: OwnerUpdateSink;
  /**
   * Hears that a start code bound the owner, once the binding is stored, with the owner it
   * replaced, if any; nothing when absent.
   */
  readonly onOwnerPaired?: (replaced: OwnerBinding | undefined) => void;
  /**
   * Hears that a start code bound a new owner in an earlier owner's place, at once after the
   * binding is stored and before any message goes out; nothing when absent.
   */
  readonly onOwnerReplaced?: (replaced: OwnerBinding) => void;
}

interface Call {
  readonly signal: AbortSignal;
}

const pageSize = 50;
// One pass handles at most this many pages; the next update or restart picks up the rest.
const maxPages = 20;
const botIdPattern = /^(\d+):/;

function botIdOf(token: string): string {
  const botId = botIdPattern.exec(token)?.[1];
  if (botId === undefined) {
    throw new BinferenceError({
      code: "telegram.bad_token",
      message: "A bot token starts with the bot's numeric id and a colon. Check telegram.botToken.",
    });
  }
  return botId;
}

// The views a new owner starts from, under the welcome (decision 0475).
const welcomeViews: readonly (readonly PressableCommand[])[] = [["status", "wallet", "help"]];

// The owner's language, else the sender's Telegram language: `zh` and its variants mean Chinese.
function formatterFor(display: TelegramIngressOptions["display"]) {
  const formatters = createOwnerFormatters();
  return (target: ReplyTarget): Formatter => {
    const { locale, timeZone } = display();
    const isChinese = target.languageCode?.toLowerCase().startsWith("zh") === true;
    return formatters({ locale: locale ?? (isChinese ? "zh" : "en"), timeZone });
  };
}

// The words of a reply as its lines: its pieces drawn as a notice's, one line at each line break.
function repliesFor(
  display: TelegramIngressOptions["display"],
): Pick<EntryContext, "lines" | "welcomeButtons"> {
  const formatterOf = formatterFor(display);
  return {
    lines: (key, target) => {
      const formatter = formatterOf(target);
      const runs = pieceRuns(formatter.pieces(key), formatter);
      return linesOfRuns(runs).map((line) => ({ block: { kind: "text" }, runs: line }));
    },
    welcomeButtons: (target) => {
      const formatter = formatterOf(target);
      // oxlint-disable-next-line eslint/no-restricted-properties -- the formatter's message method picks i18n text by key; no error message is read
      return goRows((key) => formatter.message(key), welcomeViews);
    },
  };
}

async function handleInOrder(
  entries: readonly InboxEntry[],
  context: EntryContext,
  call: Call,
): Promise<EntryOutcome> {
  return entries.reduce<Promise<EntryOutcome>>(
    async (previous, entry) =>
      (await previous) === "later" ? "later" : handleEntry(entry, context, call),
    Promise.resolve("handled"),
  );
}

// An update stored before decision 0416 may hold U+0000, which the agent's inbox would refuse: it
// is handled with U+FFFD in its place.
function readable(entry: InboxEntry): InboxEntry {
  return { ...entry, payload: replaceNulDeep(entry.payload) };
}

function updateOf(update: JsonValue): ChatUpdate {
  const parsed = chatUpdateSchema.safeParse(update);
  if (!parsed.success) {
    throw new BinferenceError({
      code: "telegram.bad_update",
      message: "An update needs a whole, non-negative update_id to be stored.",
    });
  }
  return parsed.data;
}

// An update as the inbox keeps it: with U+FFFD in place of each U+0000 (decision 0416), screened,
// under its bot's key.
function draftOf(sent: JsonValue, keyPrefix: string, receivedAtMs: number): InboxDraft {
  const update = replaceNulDeep(sent);
  const parsed = updateOf(update);
  const stored = screenUpdate(update, parsed);
  return {
    source: "telegram",
    sourceKey: `${keyPrefix}${String(parsed.updateId)}`,
    payload: { update: stored.update, isRedacted: stored.isRedacted },
    receivedAtMs,
  };
}

// At most one pass runs and one waits; a caller that finds one waiting shares it.
function serialized(pass: (call: Call) => Promise<void>): (call: Call) => Promise<void> {
  let running: Promise<void> = Promise.resolve();
  let waiting: Promise<void> | undefined;
  return (call) => {
    if (waiting !== undefined) {
      return waiting;
    }
    const next = (async (): Promise<void> => {
      await running;
      waiting = undefined;
      await pass(call);
    })();
    waiting = next;
    running = next.catch(() => undefined);
    return next;
  };
}

/**
 * Creates the Telegram ingress for one bot. An update nested past `maxJsonDepth` is dropped with
 * the log line `telegram.update_too_deep` and acknowledged (decision 0417). Each other update
 * comes in with U+FFFD in place of every U+0000 in its text and keys (decision 0416), then is
 * screened (a secret is cut to its ids),
 * stored under `tg:<bot id>:<update id>`, and handled after it is stored: pairing by start code,
 * owner checks by numeric id, secrets deleted with a warning, the rest handed to `onOwnerUpdate`.
 * A repeated update id is stored once and handled once.
 */
export function createTelegramIngress(options: TelegramIngressOptions): TelegramIngress {
  const { stores, clock, logger } = options;
  const keyPrefix = `tg:${botIdOf(options.api.token)}:`;
  const context: EntryContext = {
    ...stores,
    calls: createBotCalls(options.api),
    clock,
    logger,
    ...repliesFor(options.display),
    onOwnerUpdate: options.onOwnerUpdate,
    onOwnerPaired: options.onOwnerPaired ?? (() => undefined),
    onOwnerReplaced: options.onOwnerReplaced ?? (() => undefined),
  };
  const passFrom = async (call: Call, pagesLeft: number): Promise<void> => {
    const stored = await stores.inbox.unhandled({ keyPrefix, limit: pageSize }, call);
    const entries = stored.map(readable);
    if (entries.length === 0) {
      return;
    }
    const outcome = await handleInOrder(entries, context, call);
    if (outcome === "handled" && pagesLeft > 1) {
      await passFrom(call, pagesLeft - 1);
    }
  };
  const pass = serialized(async (call) => passFrom(call, maxPages));
  return {
    receive: async (sent, call) => {
      // Decision 0417: an update nested past the bound is dropped before anything walks it, and
      // resolving acknowledges it, so the updates after it go on.
      if (valueNestsDeeperThan(sent)) {
        logger.warn("telegram.update_too_deep");
        return;
      }
      await stores.inbox.admit(draftOf(sent, keyPrefix, clock.now()), call);
      // Stored is what the caller waits for; a failed pass is retried by the next one.
      try {
        await pass(call);
      } catch (error) {
        call.signal.throwIfAborted();
        const errorCode = error instanceof BinferenceError ? error.code : "unexpected";
        logger.error("telegram.pass_failed", { errorCode });
      }
    },
    resume: async (call) => pass(call),
  };
}
