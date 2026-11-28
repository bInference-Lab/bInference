import { BinferenceError, type Clock } from "@binference/core";
import type { Api } from "grammy";
import { callBotApi } from "../api/call-bot-api.js";
import type { PollWatch } from "./poll-watch.js";

/** How long a conflict may last before polling stops, as with another engine on the token. */
export const conflictGiveUpMs = 120_000;

/** What polling does about one conflict after another. */
export interface PollConflicts {
  /**
   * Answers a 409 from `getUpdates`. The first of a conflict deletes the webhook, keeping the
   * updates Telegram holds; a failed delete is logged once and tried again at the next 409.
   * Resolves `true` while polling should back off and try again, `false` once the conflict has
   * held 2 minutes since its first 409.
   */
  onConflict(signal: AbortSignal): Promise<boolean>;
  /** A `getUpdates` succeeded: the conflict, if any, is over. */
  reset(): void;
}

/** What {@link createPollConflicts} works with. */
export interface PollConflictsOptions {
  /** The bot's `Api`, with its throttler. */
  readonly api: Api;
  readonly watch: PollWatch;
  readonly clock: Clock;
}

/**
 * Creates the conflict handling for one bot. A 409 comes from a webhook set on the token, which
 * the bot's own `deleteWebhook` removes within the 2 minutes, or from another program polling the
 * token, such as a second engine (decision 0140), which outlasts them and stops polling here.
 */
export function createPollConflicts(options: PollConflictsOptions): PollConflicts {
  const state: { isCleared: boolean; firstAtMs: number | undefined } = {
    isCleared: false,
    firstAtMs: undefined,
  };
  const clearOnce = async (signal: AbortSignal): Promise<void> => {
    if (state.isCleared) {
      return;
    }
    try {
      await callBotApi("deleteWebhook", signal, async (grammySignal) =>
        options.api.deleteWebhook({ drop_pending_updates: false }, grammySignal),
      );
      state.isCleared = true;
    } catch (error) {
      signal.throwIfAborted();
      const errorCode = error instanceof BinferenceError ? error.code : "telegram.api_failed";
      options.watch.troubled("telegram.webhook_clear_failed", { errorCode });
    }
  };
  return {
    onConflict: async (signal) => {
      const now = options.clock.now();
      state.firstAtMs ??= now;
      if (now - state.firstAtMs >= conflictGiveUpMs) {
        return false;
      }
      options.watch.troubled("telegram.poll_conflict");
      await clearOnce(signal);
      return true;
    },
    reset: () => {
      state.isCleared = false;
      state.firstAtMs = undefined;
    },
  };
}
