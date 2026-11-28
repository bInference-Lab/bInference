import { BinferenceError, type Clock, type Logger } from "@binference/core";
import type { Api } from "grammy";
import { callBotApi } from "../api/call-bot-api.js";
import { previewSignal } from "../throttle/preview-signal.js";

/**
 * When the typing indicator last went to each chat, shared by the intake and the replies, so the
 * indicator sent as a message arrives and the turn's own sends never go twice inside 4 seconds.
 */
export interface TypingPace {
  /** How long until the indicator may go to the chat again: 0 when it may go now. */
  waitMs(chatId: number): number;
  /** Notes that the indicator goes to the chat now. */
  sending(chatId: number): void;
  /** Forgets a send that never reached the chat, so the next one may go at once. */
  unsent(chatId: number): void;
}

/** What the typing indicator is sent and timed with. */
export interface TypingParts {
  /** The bot's grammY `Api`, with the token's throttler installed. */
  readonly api: Api;
  readonly clock: Clock;
  readonly logger: Logger;
  /** When the indicator last went to each chat. */
  readonly pace: TypingPace;
}

/** The typing indicator of one running turn, in the owner's chat. */
export interface ChatTyping {
  /** Ends the indicator: no more is sent, and the one under way goes no further. */
  stop(): void;
}

// Telegram shows the indicator for 5 seconds, so it is sent again before then.
const renewMs = 4_000;
// Failures in a row, a dropped send left out, before the indicator stops for the turn.
const maxFailures = 5;
// The most chats the pace remembers; the owner's private chat is the one that counts.
const maxChats = 64;

/** Creates the pace of the typing indicator for one bot. */
export function createTypingPace(clock: Clock): TypingPace {
  const sentAt = new Map<number, number>();
  return {
    waitMs: (chatId) => {
      const last = sentAt.get(chatId);
      return last === undefined ? 0 : Math.max(0, last + renewMs - clock.now());
    },
    sending: (chatId) => {
      sentAt.delete(chatId);
      sentAt.set(chatId, clock.now());
      const oldest = sentAt.keys().next();
      if (sentAt.size > maxChats && oldest.done !== true) {
        sentAt.delete(oldest.value);
      }
    },
    unsent: (chatId) => {
      sentAt.delete(chatId);
    },
  };
}

function codeOf(error: ErrorOptions["cause"]): string {
  return error instanceof BinferenceError ? error.code : "unexpected";
}

// One send of the indicator: answers the failures in a row after it. A send the throttler
// dropped, for a call in line or a wait in its chat, changes nothing.
async function sendTyping(
  parts: TypingParts,
  at: { readonly chatId: number; readonly signal: AbortSignal },
  failures: number,
): Promise<number> {
  parts.pace.sending(at.chatId);
  try {
    const signal = previewSignal(at.signal);
    await callBotApi("sendChatAction", signal, async (sent) =>
      parts.api.sendChatAction(at.chatId, "typing", {}, sent),
    );
    return 0;
  } catch (error) {
    parts.pace.unsent(at.chatId);
    if (at.signal.aborted || codeOf(error) === "telegram.preview_dropped") {
      return failures;
    }
    parts.logger.info("telegram.typing_failed", { errorCode: codeOf(error) });
    return failures + 1;
  }
}

// Sends the indicator when the pace allows; else waits for the time it names, and sends then.
async function typeUntilStopped(
  parts: TypingParts,
  at: { readonly chatId: number; readonly signal: AbortSignal },
): Promise<void> {
  let failures = 0;
  while (failures < maxFailures && !at.signal.aborted) {
    const waitMs = parts.pace.waitMs(at.chatId);
    if (waitMs === 0) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one send at a time, then its wait
      failures = await sendTyping(parts, at, failures);
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- the next send waits for its time
    await parts.clock.sleep(waitMs === 0 ? renewMs : waitMs, at.signal).catch(() => undefined);
  }
}

/**
 * Sends the typing indicator to a chat once, unless it went there in the last 4 seconds: the
 * moment the owner's message is taken, before it reaches the agent. Resolves once the send is
 * done; it never rejects, and a failure is logged.
 */
export async function typeOnce(parts: TypingParts, chatId: number): Promise<void> {
  if (parts.pace.waitMs(chatId) === 0) {
    await sendTyping(parts, { chatId, signal: new AbortController().signal }, 0);
  }
}

/**
 * Shows Telegram's typing indicator in a chat while a turn runs (decision 0372): at once, or when
 * 4 seconds have passed since it last went to the chat, then every 4 seconds, one send at a time,
 * until it is stopped. Each send gives way to the chat's other calls and to a wait Telegram asked
 * for, and is skipped then, never queued; after 5 failures in a row the indicator stops for the
 * turn.
 */
export function startTyping(parts: TypingParts, chatId: number): ChatTyping {
  const stopped = new AbortController();
  void typeUntilStopped(parts, { chatId, signal: stopped.signal });
  return {
    stop: () => {
      stopped.abort();
    },
  };
}
