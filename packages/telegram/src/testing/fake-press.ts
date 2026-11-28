import type { JsonValue } from "@binference/core";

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
}

// Press updates take ids far above the pushed ones, so the two never meet.
const pressBase = 9000;

/** The `callback_query` update of the press numbered `pressNumber`, counted from 1. */
export function callbackUpdate(press: FakePress, pressNumber: number): JsonValue {
  const updateId = pressBase + pressNumber;
  const chat = { id: press.chatId ?? press.from, type: press.chatType ?? "private" };
  const language = press.languageCode === undefined ? {} : { language_code: press.languageCode };
  return {
    update_id: updateId,
    callback_query: {
      id: `press-${String(updateId)}`,
      from: { id: press.from, is_bot: press.isBot ?? false, first_name: "Fixture", ...language },
      chat_instance: "1",
      data: press.data,
      message: { message_id: press.messageId, date: 1, chat },
    },
  };
}
