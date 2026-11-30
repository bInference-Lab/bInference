import { z } from "zod";
import type { ButtonRows } from "../ingress/bot-calls.js";

/** Who sent a message or pressed a button. Only the numeric id names a person. */
export interface BotSender {
  readonly id: number;
  readonly isBot: boolean;
  /** The language the sender's Telegram app runs in, such as `zh-hans`. */
  readonly languageCode?: string;
}

/**
 * A photo in a message: its largest size, as Telegram keeps it, or a PNG, JPEG or WebP the owner
 * sent as a document.
 */
export interface PostedPhoto {
  /** The id the bot downloads the photo by; it works only for this bot. */
  readonly fileId: string;
  /** Its size in bytes, when Telegram names it. */
  readonly sizeBytes?: number;
}

/** A chat message, or an edit of one. */
export interface ChatPost {
  readonly kind: "message" | "edit";
  readonly updateId: number;
  readonly messageId: number;
  readonly chatId: number;
  /** `private`, `group`, `supergroup` or `channel`. */
  readonly chatType: string;
  /** The topic of a chat with topics. */
  readonly threadId?: number;
  readonly sender?: BotSender;
  /** Posted on behalf of a chat, such as an anonymous group admin or a channel. */
  readonly hasSenderChat: boolean;
  /** Sent through another bot's inline mode. */
  readonly isViaBot: boolean;
  /** Forwarded by hand, or forwarded automatically from a linked channel. */
  readonly isForwarded: boolean;
  /** The text, or a media message's caption. */
  readonly text?: string;
  /** The photo of a photo message, or the image of an image document. */
  readonly photo?: PostedPhoto;
  /** The album the message is one part of; Telegram sends each photo of an album on its own. */
  readonly albumId?: string;
}

/** A press of an inline button. */
export interface ButtonPress {
  readonly kind: "callback";
  readonly updateId: number;
  readonly callbackId: string;
  readonly sender: BotSender;
  readonly data?: string;
  /** The chat the button's message sits in; absent for an inline-mode message. */
  readonly chatId?: number;
  readonly chatType?: string;
  readonly messageId?: number;
  /** The topic thread the button's message sits in, where a reply to the press goes. */
  readonly threadId?: number;
  /**
   * The buttons of the button's message as Telegram sends them back with the press, row by row;
   * absent when it sent none, or when a button holds neither callback data nor a Mini App, which
   * binference never draws.
   */
  readonly keyboard?: ButtonRows;
}

/** An update of a kind binference does not read. */
export interface OtherUpdate {
  readonly kind: "other";
  readonly updateId: number;
}

/** A Telegram update in binference's own shape. */
export type ChatUpdate = ChatPost | ButtonPress | OtherUpdate;

const rawSenderSchema = z.looseObject({
  id: z.int().positive(),
  is_bot: z.boolean(),
  language_code: z.string().optional(),
});

const rawChatSchema = z.looseObject({ id: z.int(), type: z.string() });

const presenceSchema = z.looseObject({}).optional();

const rawPhotoSizeSchema = z.looseObject({
  file_id: z.string().min(1),
  width: z.int(),
  height: z.int(),
  file_size: z.int().nonnegative().optional(),
});

const rawDocumentSchema = z.looseObject({
  file_id: z.string().min(1),
  mime_type: z.string().optional(),
  file_size: z.int().nonnegative().optional(),
});

const rawPostSchema = z.looseObject({
  message_id: z.int(),
  chat: rawChatSchema,
  from: rawSenderSchema.optional(),
  sender_chat: presenceSchema,
  via_bot: presenceSchema,
  forward_origin: presenceSchema,
  is_automatic_forward: z.boolean().optional(),
  message_thread_id: z.int().optional(),
  text: z.string().optional(),
  caption: z.string().optional(),
  photo: z.array(rawPhotoSizeSchema).min(1).optional(),
  document: rawDocumentSchema.optional(),
  media_group_id: z.string().optional(),
});

const rawButtonSchema = z.looseObject({
  text: z.string(),
  callback_data: z.string().optional(),
  web_app: z.looseObject({ url: z.string() }).optional(),
  style: z.enum(["danger", "success", "primary"]).optional(),
});

// A keyboard in a shape binference cannot read is left out; the press still counts.
const rawMarkupSchema = z
  .looseObject({ inline_keyboard: z.array(z.array(rawButtonSchema)) })
  .optional()
  .catch(undefined);

const rawPressSchema = z.looseObject({
  id: z.string(),
  from: rawSenderSchema,
  data: z.string().optional(),
  message: z
    .looseObject({
      message_id: z.int(),
      chat: rawChatSchema,
      message_thread_id: z.int().optional(),
      reply_markup: rawMarkupSchema,
    })
    .optional(),
});

// A part Telegram sent in a shape binference cannot read makes the update an `other` one.
const rawUpdateSchema = z.looseObject({
  update_id: z.int().nonnegative(),
  message: rawPostSchema.optional().catch(undefined),
  edited_message: rawPostSchema.optional().catch(undefined),
  callback_query: rawPressSchema.optional().catch(undefined),
});

type RawSender = z.output<typeof rawSenderSchema>;
type RawPost = z.output<typeof rawPostSchema>;
type RawPress = z.output<typeof rawPressSchema>;
type RawUpdate = z.output<typeof rawUpdateSchema>;

function senderOf(raw: RawSender): BotSender {
  return {
    id: raw.id,
    isBot: raw.is_bot,
    ...(raw.language_code === undefined ? {} : { languageCode: raw.language_code }),
  };
}

// Telegram lists a photo's sizes; the bot reads the one with the most pixels.
function photoOf(sizes: RawPost["photo"]): PostedPhoto | undefined {
  const largest = sizes?.reduce((best, size) =>
    size.width * size.height > best.width * best.height ? size : best,
  );
  if (largest === undefined) {
    return undefined;
  }
  const sizeBytes = largest.file_size;
  return { fileId: largest.file_id, ...(sizeBytes === undefined ? {} : { sizeBytes }) };
}

// The image types the agent reads (protocol spec, section 7.7): a document of one of them is read
// as a photo is, since Telegram sends an uncompressed image as a document.
const imageTypes: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/webp"]);

function imageDocumentOf(document: RawPost["document"]): PostedPhoto | undefined {
  if (document?.mime_type === undefined || !imageTypes.has(document.mime_type)) {
    return undefined;
  }
  const sizeBytes = document.file_size;
  return { fileId: document.file_id, ...(sizeBytes === undefined ? {} : { sizeBytes }) };
}

function postOf(kind: ChatPost["kind"], updateId: number, raw: RawPost): ChatPost {
  const text = raw.text ?? raw.caption;
  const photo = photoOf(raw.photo) ?? imageDocumentOf(raw.document);
  return {
    kind,
    updateId,
    messageId: raw.message_id,
    chatId: raw.chat.id,
    chatType: raw.chat.type,
    ...(raw.message_thread_id === undefined ? {} : { threadId: raw.message_thread_id }),
    ...(raw.from === undefined ? {} : { sender: senderOf(raw.from) }),
    hasSenderChat: raw.sender_chat !== undefined,
    isViaBot: raw.via_bot !== undefined,
    isForwarded: raw.forward_origin !== undefined || raw.is_automatic_forward === true,
    ...(text === undefined ? {} : { text }),
    ...(photo === undefined ? {} : { photo }),
    ...(raw.media_group_id === undefined ? {} : { albumId: raw.media_group_id }),
  };
}

type RawButton = z.output<typeof rawButtonSchema>;
type Button = ButtonRows[number][number];

function buttonOf(raw: RawButton): Button | undefined {
  if (raw.callback_data !== undefined) {
    const style = raw.style === undefined ? {} : { style: raw.style };
    return { text: raw.text, data: raw.callback_data, ...style };
  }
  return raw.web_app === undefined ? undefined : { text: raw.text, webApp: raw.web_app.url };
}

function isButton(button: Button | undefined): button is Button {
  return button !== undefined;
}

// The pressed message's buttons as binference draws them, or none when one of them is of a kind
// binference never draws, so no edit can put the others back as they were.
function keyboardOf(markup: z.output<typeof rawMarkupSchema>): ButtonRows | undefined {
  const rows = (markup?.inline_keyboard ?? []).map((row) => row.map(buttonOf));
  const read = rows.map((row) => row.filter(isButton));
  const isWhole = rows.every((row, at) => row.length === read[at]?.length);
  return markup === undefined || !isWhole ? undefined : read;
}

function pressOf(updateId: number, raw: RawPress): ButtonPress {
  // oxlint-disable-next-line eslint/no-restricted-properties -- Telegram names the button's chat message "message"; this is the one place that reads it
  const { message: buttonMessage } = raw;
  const keyboard = keyboardOf(buttonMessage?.reply_markup);
  return {
    kind: "callback",
    updateId,
    callbackId: raw.id,
    sender: senderOf(raw.from),
    ...(raw.data === undefined ? {} : { data: raw.data }),
    ...(buttonMessage === undefined
      ? {}
      : {
          chatId: buttonMessage.chat.id,
          chatType: buttonMessage.chat.type,
          messageId: buttonMessage.message_id,
          ...(buttonMessage.message_thread_id === undefined
            ? {}
            : { threadId: buttonMessage.message_thread_id }),
        }),
    ...(keyboard === undefined ? {} : { keyboard }),
  };
}

function chatUpdateOf(raw: RawUpdate): ChatUpdate {
  // oxlint-disable-next-line eslint/no-restricted-properties -- Telegram names an update's chat message "message"; this is the one place that reads it
  const { message: posted, edited_message: edited, callback_query: pressed } = raw;
  if (posted !== undefined) {
    return postOf("message", raw.update_id, posted);
  }
  if (edited !== undefined) {
    return postOf("edit", raw.update_id, edited);
  }
  if (pressed !== undefined) {
    return pressOf(raw.update_id, pressed);
  }
  return { kind: "other", updateId: raw.update_id };
}

/**
 * Parses a Telegram update as the Bot API sends it into a {@link ChatUpdate}. Only `update_id` is
 * required; a message, edit or button press in a shape it cannot read makes an `other` update.
 */
export const chatUpdateSchema: z.ZodType<ChatUpdate> = rawUpdateSchema.transform(chatUpdateOf);
