import type { RichLine } from "@binference/rich-text";
import type { Api } from "grammy";
import { isEntitiesUnparsed } from "../api/bot-api-error.schema.js";
import { callBotApi } from "../api/call-bot-api.js";
import { unlessGone } from "../api/unless-gone.js";
import { richHtmlOf, richPlainOf } from "../format/rich-html.js";

/** Where a card message sits in Telegram. */
export interface MessageAt {
  readonly chatId: number;
  readonly messageId: number;
}

/** A card's button: its label, its callback data, and its colour, green or red. */
export interface CardButton {
  readonly text: string;
  readonly data: string;
  readonly style: "success" | "danger";
}

/** A card message to send: its lines and its buttons, in one row. */
interface CardMessage {
  readonly chatId: number;
  /** The agent's topic in the owner's chat. */
  readonly threadId?: number;
  readonly lines: readonly RichLine[];
  readonly buttons: readonly CardButton[];
}

interface Call {
  readonly signal: AbortSignal;
}

/** The Bot API calls cards make, with their faults mapped. */
export interface CardCalls {
  /** Sends a card in HTML with its buttons; answers its message id. */
  send(card: CardMessage, call: Call): Promise<number>;
  /**
   * Edits a card message into its receipt and removes its buttons. A message Telegram no longer
   * has, or one that shows the receipt already, counts as done.
   */
  receipt(at: MessageAt, lines: readonly RichLine[], call: Call): Promise<void>;
  /** Removes a message's buttons; one Telegram no longer has, or one without them, counts as done. */
  dropButtons(at: MessageAt, call: Call): Promise<void>;
}

/** A message's text and how Telegram reads it. */
interface Written {
  readonly text: string;
  readonly parse?: { readonly parse_mode: "HTML" };
}

// A message Telegram cannot parse as HTML goes again as its plain text, so the owner still sees
// the card or its receipt.
async function inHtmlOrPlain<T>(
  lines: readonly RichLine[],
  write: (written: Written) => Promise<T>,
): Promise<T> {
  try {
    return await write({ text: richHtmlOf(lines), parse: { parse_mode: "HTML" } });
  } catch (error) {
    if (!isEntitiesUnparsed(error)) {
      throw error;
    }
    return write({ text: richPlainOf(lines) });
  }
}

/** Binds the cards' Bot API calls to a grammY `Api` for the bot. */
export function createCardCalls(api: Api): CardCalls {
  return {
    send: async (card, call) => {
      const markup = {
        reply_markup: {
          inline_keyboard: [
            card.buttons.map((button) => ({
              text: button.text,
              callback_data: button.data,
              style: button.style,
            })),
          ],
        },
        ...(card.threadId === undefined ? {} : { message_thread_id: card.threadId }),
      };
      const sent = await inHtmlOrPlain(card.lines, async ({ text, parse }) =>
        callBotApi("sendMessage", call.signal, async (signal) =>
          api.sendMessage(card.chatId, text, { ...markup, ...parse }, signal),
        ),
      );
      return sent.message_id;
    },
    receipt: async (at, lines, call) =>
      unlessGone(
        inHtmlOrPlain(lines, async ({ text, parse }) =>
          callBotApi("editMessageText", call.signal, async (signal) =>
            api.editMessageText(at.chatId, at.messageId, text, { ...parse }, signal),
          ),
        ),
      ),
    dropButtons: async (at, call) =>
      unlessGone(
        callBotApi("editMessageReplyMarkup", call.signal, async (signal) =>
          api.editMessageReplyMarkup(at.chatId, at.messageId, {}, signal),
        ),
      ),
  };
}
