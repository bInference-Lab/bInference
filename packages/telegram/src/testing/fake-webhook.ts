import { z } from "zod";

/** The bot's webhook, as the Bot API keeps it: while one is set, `getUpdates` is refused. */
export interface FakeWebhook {
  /** Sets a webhook, as `setWebhook` or another program on the token does. */
  set(url: string): void;
  /** Whether a webhook is set now. */
  isSet(): boolean;
  /** Deletes the webhook, as `deleteWebhook` does; says whether the call drops held updates. */
  remove(body: string): { readonly dropsUpdates: boolean };
}

/** Telegram's words for a `getUpdates` while a webhook is set. */
export const webhookConflict =
  "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first";

const deleteSchema = z.looseObject({ drop_pending_updates: z.boolean().optional() });

/** Creates a bot with no webhook. */
export function createFakeWebhook(): FakeWebhook {
  const state = { url: "" };
  return {
    set: (url) => {
      state.url = url;
    },
    isSet: () => state.url !== "",
    remove: (body) => {
      state.url = "";
      return { dropsUpdates: deleteSchema.parse(JSON.parse(body)).drop_pending_updates === true };
    },
  };
}
