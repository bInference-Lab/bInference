import type { JsonValue } from "@binference/core";
import type { FakeMessage } from "./fake-chat.js";

/** A press of an inline button, as Telegram reports it to the bot. */
export interface FakePress {
  /** The presser's numeric Telegram id. */
  readonly from: number;
  /** The callback data the button carries, or any text a forged press sends. */
  readonly data: string;
  /** The message the button sits on. */
  readonly messageId: number;
  /** The chat of that message; the presser's private chat by default. */
  readonly chatId?: number;
  readonly chatType?: string;
  readonly isBot?: boolean;
  readonly languageCode?: string;
  /** Whether Telegram sends the message's buttons back with the press; it does by default. */
  readonly sendsKeyboard?: boolean;
}

// Press updates take ids far above the pushed ones, so the two never meet.
const pressBase = 9000;

// A message's buttons as Telegram sends them back with a press: its `reply_markup`, none without
// buttons; and its topic thread, when it sits in one.
function markupOf(
  message: FakeMessage | undefined,
  press: FakePress,
): Readonly<Record<string, JsonValue>> {
  const sent = press.sendsKeyboard === false ? [] : (message?.buttons ?? []);
  const rows = sent.map((row) =>
    row.map(({ text, data, webApp, style }) => ({
      text,
      ...(data === undefined ? {} : { callback_data: data }),
      ...(webApp === undefined ? {} : { web_app: { url: webApp } }),
      ...(style === undefined ? {} : { style }),
    })),
  );
  const thread = message?.threadId === undefined ? {} : { message_thread_id: message.threadId };
  return rows.length === 0 ? thread : { ...thread, reply_markup: { inline_keyboard: rows } };
}

/**
 * The `callback_query` update of the press numbered `pressNumber`, counted from 1, with the
 * pressed message's buttons as the chat keeps them now.
 */
export function callbackUpdate(
  press: FakePress,
  sent: { readonly pressNumber: number; readonly messages: readonly FakeMessage[] },
): JsonValue {
  const updateId = pressBase + sent.pressNumber;
  const chat = { id: press.chatId ?? press.from, type: press.chatType ?? "private" };
  const language = press.languageCode === undefined ? {} : { language_code: press.languageCode };
  const pressed = sent.messages.find(
    (message) => message.messageId === press.messageId && message.chatId === chat.id,
  );
  return {
    update_id: updateId,
    callback_query: {
      id: `press-${String(updateId)}`,
      from: { id: press.from, is_bot: press.isBot ?? false, first_name: "Fixture", ...language },
      chat_instance: "1",
      data: press.data,
      message: {
        message_id: press.messageId,
        date: 1,
        chat,
        ...markupOf(pressed, press),
      },
    },
  };
}
