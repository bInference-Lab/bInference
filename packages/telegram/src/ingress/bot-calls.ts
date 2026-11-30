import type { RichLine } from "@binference/rich-text";
import type { Api } from "grammy";
import { isEntitiesUnparsed } from "../api/bot-api-error.schema.js";
import { callBotApi } from "../api/call-bot-api.js";
import { unlessGone } from "../api/unless-gone.js";
import { richHtmlOf, richPlainOf } from "../format/rich-html.js";
import { splitRichLines } from "../split/split-rich-lines.js";
import { splitText } from "../split/split-text.js";
import { sayFileWith, type UploadedFile } from "./bot-file-calls.js";
import type { ReplyTarget } from "./decide-update.js";

/**
 * An inline button: a press carries its callback data, or opens the Mini App at an HTTPS URL. A
 * button with callback data may carry its colour: red, green or blue.
 */
type Button =
  | {
      readonly text: string;
      readonly data: string;
      readonly style?: "danger" | "success" | "primary";
    }
  | { readonly text: string; readonly webApp: string };

/** Rows of inline buttons. */
export type ButtonRows = readonly (readonly Button[])[];

/** How a plain-text message goes out: the message it answers, and its buttons. */
interface SendOptions {
  readonly signal: AbortSignal;
  /** The message of the chat it replies to; it goes on its own when Telegram no longer has it. */
  readonly replyTo?: number;
  readonly buttons?: ButtonRows;
}

/** Where a message sits in Telegram. */
interface MessageAt {
  readonly chatId: number;
  readonly messageId: number;
}

/** The Bot API calls the ingress and the fast commands make, with their faults mapped. */
export interface BotCalls {
  /** Sends a plain-text message, with no link preview. */
  reply(target: ReplyTarget, text: string, options: SendOptions): Promise<void>;
  /**
   * Sends text as plain-text messages of at most 4,096 characters, split at line breaks, one at a
   * time so they reach the chat in order; each answers `replyTo`, and the last carries the buttons.
   */
  say(target: ReplyTarget, text: string, options: SendOptions): Promise<void>;
  /**
   * Sends lines that fit one message as Telegram HTML drawn only from the fixed tags of
   * `rich-html.ts`, with no link preview, as a reply to `replyTo` and with the buttons when given.
   * A message Telegram answers with a 400 it cannot parse, which it never sent, goes once more as
   * its plain text, with no parse mode.
   */
  replyRich(target: ReplyTarget, lines: readonly RichLine[], options: SendOptions): Promise<void>;
  /**
   * Sends lines as Telegram HTML drawn only from the fixed tags of `rich-html.ts`, in messages of
   * at most 4,096 characters split at line breaks, one at a time, with no link preview; each
   * answers `replyTo`, and the last carries the buttons. A message Telegram cannot parse goes once
   * more as its plain text, with no parse mode.
   */
  sayRich(target: ReplyTarget, lines: readonly RichLine[], options: SendOptions): Promise<void>;
  /**
   * Sends an image the bot made as a photo, its caption drawn as `sayRich` draws its lines, with no
   * link preview. A caption Telegram cannot parse goes once more as its plain text. When Telegram
   * refuses the photo itself, the caption's lines go as a message, so the owner still reads them.
   */
  sayPhoto(
    target: ReplyTarget,
    photo: {
      readonly png: Uint8Array;
      readonly caption: readonly RichLine[];
      /** The file's name, which names its format; `address.png` when left out. */
      readonly fileName?: string;
    },
    options: { readonly signal: AbortSignal },
  ): Promise<void>;
  /**
   * Sends a file as a document, its caption as HTML or, when Telegram cannot parse it, as plain
   * text (decision 0400); a document Telegram refuses otherwise goes as its caption alone.
   */
  sayDocument(
    target: ReplyTarget,
    document: Omit<UploadedFile, "fallback">,
    options: { readonly signal: AbortSignal },
  ): Promise<void>;
  /**
   * Sends an MP4 as a video Telegram plays in place, captioned as `sayDocument` captions a document
   * (decision 0405); a video Telegram refuses goes as its caption alone.
   */
  sayVideo(
    target: ReplyTarget,
    video: Omit<UploadedFile, "fallback">,
    options: { readonly signal: AbortSignal },
  ): Promise<void>;
  /**
   * Sends speech as a voice note, Ogg Opus, MP3 or M4A, with no caption when its caption has no
   * line (decision 0405); a voice note Telegram refuses goes as its fallback lines.
   */
  sayVoice(
    target: ReplyTarget,
    voice: UploadedFile,
    options: { readonly signal: AbortSignal },
  ): Promise<void>;
  /**
   * Edits a plain-text message and its buttons. A message Telegram no longer has, or one that
   * shows the same already, counts as done.
   */
  edit(at: MessageAt, text: string, options: SendOptions): Promise<void>;
  /**
   * Edits a message into lines that fit one message, as Telegram HTML drawn only from the fixed
   * tags of `rich-html.ts`, and its buttons; as its plain text when Telegram cannot parse it. A
   * message Telegram no longer has, or one that shows the same already, counts as done.
   */
  editRich(at: MessageAt, lines: readonly RichLine[], options: SendOptions): Promise<void>;
  /**
   * Sets a message's buttons and keeps its text; no rows removes them all. A message Telegram no
   * longer has, or one that shows these buttons already, counts as done.
   */
  editButtons(
    at: MessageAt,
    buttons: ButtonRows,
    options: { readonly signal: AbortSignal },
  ): Promise<void>;
  /**
   * Answers a button press: with a short notice, or silently to stop the button's spinner. A
   * notice over Telegram's 200 characters is cut and ends with `…`, so the press still gets it.
   */
  answer(
    callbackId: string,
    notice: string | undefined,
    options: { readonly signal: AbortSignal },
  ): Promise<void>;
  /** Deletes a message; one Telegram no longer has or may not delete counts as deleted. */
  deleteMessage(
    chatId: number,
    messageId: number,
    options: { readonly signal: AbortSignal },
  ): Promise<void>;
}

/** Binds the ingress's and the fast commands' Bot API calls to a grammY `Api` for the bot. */
function markupOf(buttons: ButtonRows | undefined) {
  const inlineKeyboard = (buttons ?? []).map((row) =>
    row.map((button) =>
      "webApp" in button
        ? { text: button.text, web_app: { url: button.webApp } }
        : {
            text: button.text,
            callback_data: button.data,
            ...(button.style === undefined ? {} : { style: button.style }),
          },
    ),
  );
  return { reply_markup: { inline_keyboard: inlineKeyboard } };
}

function sendOptionsOf(target: ReplyTarget, options: SendOptions) {
  return {
    ...(target.threadId === undefined ? {} : { message_thread_id: target.threadId }),
    ...(options.replyTo === undefined
      ? {}
      : { reply_parameters: { message_id: options.replyTo, allow_sending_without_reply: true } }),
    ...(options.buttons === undefined ? {} : markupOf(options.buttons)),
  };
}

/** The most characters a press's notice holds (Bot API `answerCallbackQuery`). */
const maxNoticeLength = 200;

// Telegram refuses a longer notice, which would leave the button spinning with no word at all.
function noticeOf(notice: string): string {
  return notice.length <= maxNoticeLength
    ? notice
    : `${splitText(notice, maxNoticeLength - 1)[0] ?? ""}…`;
}

// The pieces of a long message go one at a time, so they reach the chat in order; the last one
// carries the buttons.
async function inOrder<T>(
  pieces: readonly T[],
  options: SendOptions,
  send: (piece: T, options: SendOptions) => Promise<void>,
): Promise<void> {
  const plain = {
    signal: options.signal,
    ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
  };
  await pieces.reduce(async (previous, piece, at) => {
    await previous;
    await send(piece, at === pieces.length - 1 ? options : plain);
  }, Promise.resolve());
}

function sayWith(reply: BotCalls["reply"]): BotCalls["say"] {
  return async (target, text, options) =>
    inOrder(splitText(text), options, async (piece, each) => reply(target, piece, each));
}

// A message Telegram cannot parse as HTML goes again as its plain text, so the owner still gets it.
function replyRichWith(api: Api, reply: BotCalls["reply"]): BotCalls["replyRich"] {
  return async (target, lines, options) => {
    try {
      await callBotApi("sendMessage", options.signal, async (signal) =>
        api.sendMessage(
          target.chatId,
          richHtmlOf(lines),
          { ...sendOptionsOf(target, options), parse_mode: "HTML" },
          signal,
        ),
      );
    } catch (error) {
      if (!isEntitiesUnparsed(error)) {
        throw error;
      }
      await reply(target, richPlainOf(lines), options);
    }
  };
}

function sayRichWith(api: Api, reply: BotCalls["reply"]): BotCalls["sayRich"] {
  const replyRich = replyRichWith(api, reply);
  return async (target, lines, options) =>
    inOrder(splitRichLines(lines), options, async (piece, each) => replyRich(target, piece, each));
}

// An edit Telegram cannot parse as HTML goes again as its plain text, so the owner still reads it.
// Its refusal is a 400 too, so it is read before a 400 counts as a message gone.
function editRichWith(api: Api): BotCalls["editRich"] {
  return async (at, lines, options) => {
    const edit = async (text: string, parse: { readonly parse_mode?: "HTML" }) =>
      callBotApi("editMessageText", options.signal, async (signal) =>
        api.editMessageText(
          at.chatId,
          at.messageId,
          text,
          { ...markupOf(options.buttons), ...parse },
          signal,
        ),
      );
    const htmlOrPlain = async (): Promise<void> => {
      try {
        await edit(richHtmlOf(lines), { parse_mode: "HTML" });
      } catch (error) {
        if (!isEntitiesUnparsed(error)) {
          throw error;
        }
        await edit(richPlainOf(lines), {});
      }
    };
    await unlessGone(htmlOrPlain());
  };
}

export function createBotCalls(api: Api): BotCalls {
  const reply: BotCalls["reply"] = async (target, text, options) => {
    await callBotApi("sendMessage", options.signal, async (signal) =>
      api.sendMessage(target.chatId, text, sendOptionsOf(target, options), signal),
    );
  };
  return {
    reply,
    say: sayWith(reply),
    replyRich: replyRichWith(api, reply),
    sayRich: sayRichWith(api, reply),
    sayPhoto: async (target, photo, options) =>
      sayFileWith(api, "sendPhoto", sayRichWith(api, reply))(
        target,
        { bytes: photo.png, caption: photo.caption, fileName: photo.fileName ?? "address.png" },
        options,
      ),
    sayDocument: sayFileWith(api, "sendDocument", sayRichWith(api, reply)),
    sayVideo: sayFileWith(api, "sendVideo", sayRichWith(api, reply)),
    sayVoice: sayFileWith(api, "sendVoice", sayRichWith(api, reply)),
    edit: async (at, text, options) =>
      unlessGone(
        callBotApi("editMessageText", options.signal, async (signal) =>
          api.editMessageText(at.chatId, at.messageId, text, markupOf(options.buttons), signal),
        ),
      ),
    editRich: editRichWith(api),
    editButtons: async (at, buttons, options) =>
      unlessGone(
        callBotApi("editMessageReplyMarkup", options.signal, async (signal) =>
          api.editMessageReplyMarkup(at.chatId, at.messageId, markupOf(buttons), signal),
        ),
      ),
    answer: async (callbackId, notice, options) => {
      await callBotApi("answerCallbackQuery", options.signal, async (signal) =>
        api.answerCallbackQuery(
          callbackId,
          notice === undefined ? {} : { text: noticeOf(notice) },
          signal,
        ),
      );
    },
    deleteMessage: async (chatId, messageId, options) =>
      unlessGone(
        callBotApi("deleteMessage", options.signal, async (signal) =>
          api.deleteMessage(chatId, messageId, signal),
        ),
      ),
  };
}
