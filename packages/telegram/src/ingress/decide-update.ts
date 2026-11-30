import type { OwnerBinding } from "@binference/engine/surfaces";
import { isBareStart, startCodeIn } from "../pairing/start-code.js";
import type {
  BotSender,
  ButtonPress,
  ChatPost,
  ChatUpdate,
} from "../updates/chat-update.schema.js";

/** An update from the owner, handed to the engine: a message, an edit or a button press. */
export type OwnerUpdate = ChatPost | ButtonPress;

/** Where a reply goes, and the language the sender's app runs in. */
export interface ReplyTarget {
  readonly chatId: number;
  readonly threadId?: number;
  readonly languageCode?: string;
}

/** What the ingress does with one stored update. */
export type UpdateAction =
  | { readonly kind: "ignore" }
  | {
      readonly kind: "pair";
      readonly code: string;
      readonly userId: number;
      readonly target: ReplyTarget;
    }
  | { readonly kind: "welcome"; readonly target: ReplyTarget }
  | { readonly kind: "howToPair"; readonly target: ReplyTarget }
  | { readonly kind: "deleteSecret"; readonly messageId: number; readonly target: ReplyTarget }
  | { readonly kind: "deliver"; readonly update: OwnerUpdate };

/** One stored update and the owner it is judged against. */
export interface UpdateFacts {
  readonly update: ChatUpdate;
  readonly isRedacted: boolean;
  readonly owner: OwnerBinding | undefined;
}

const ignore: UpdateAction = { kind: "ignore" };

// A person writing in their own private chat with the bot: never a bot, a chat posting as
// itself, an inline bot's message or a group.
function personOf(post: ChatPost): BotSender | undefined {
  const sender = post.sender;
  const isPrivate =
    post.chatType === "private" && !post.hasSenderChat && !post.isViaBot && !sender?.isBot;
  return isPrivate && sender?.id === post.chatId ? sender : undefined;
}

function targetOf(post: ChatPost, sender: BotSender): ReplyTarget {
  return {
    chatId: post.chatId,
    ...(post.threadId === undefined ? {} : { threadId: post.threadId }),
    ...(sender.languageCode === undefined ? {} : { languageCode: sender.languageCode }),
  };
}

// A message's text as the person typed it, never forwarded or edited.
function typedTextOf(post: ChatPost): string | undefined {
  return post.kind === "message" && !post.isForwarded ? post.text : undefined;
}

// The /start message a deep link sends.
function startCodeOf(post: ChatPost): string | undefined {
  const text = typedTextOf(post);
  return text === undefined ? undefined : startCodeIn(text);
}

// A person who opens a bot that has no owner yet and taps Start learns how to pair; once a bot has
// an owner, nobody else hears from it.
function strangerAction(post: ChatPost, person: BotSender, facts: UpdateFacts): UpdateAction {
  const code = facts.isRedacted ? undefined : startCodeOf(post);
  if (code !== undefined) {
    return { kind: "pair", code, userId: person.id, target: targetOf(post, person) };
  }
  const text = facts.isRedacted ? undefined : typedTextOf(post);
  const asksToStart = facts.owner === undefined && text !== undefined && isBareStart(text);
  return asksToStart ? { kind: "howToPair", target: targetOf(post, person) } : ignore;
}

function decidePost(post: ChatPost, facts: UpdateFacts): UpdateAction {
  const person = personOf(post);
  if (person === undefined) {
    return ignore;
  }
  // Anyone but the owner pairs with a start code: the first, or a new one from
  // `binference telegram pair` that pairs them in the owner's place (decision 0139).
  if (person.id !== facts.owner?.userId) {
    return strangerAction(post, person, facts);
  }
  if (facts.isRedacted) {
    return { kind: "deleteSecret", messageId: post.messageId, target: targetOf(post, person) };
  }
  // The owner's `/start`, with a code or without, as Telegram sends it when the chat is opened
  // again, is answered with the welcome and never reaches the agent.
  const text = typedTextOf(post);
  const isStart = text !== undefined && (isBareStart(text) || startCodeIn(text) !== undefined);
  return isStart
    ? { kind: "welcome", target: targetOf(post, person) }
    : { kind: "deliver", update: post };
}

function decidePress(press: ButtonPress, facts: UpdateFacts): UpdateAction {
  const ownerId = facts.owner?.userId;
  const isOwners =
    !facts.isRedacted &&
    !press.sender.isBot &&
    press.sender.id === ownerId &&
    press.chatType === "private" &&
    press.chatId === ownerId;
  return isOwners ? { kind: "deliver", update: press } : ignore;
}

/**
 * Decides what to do with a stored update. Only the owner's numeric id counts, only in the owner's
 * private chat: groups, channels, bots and every other person are ignored, except that a typed
 * `/start <code>` from them is a pairing, which a valid code wins in the owner's place, and a typed
 * `/start` alone, while the bot has no owner, is answered with how to pair. The owner's own
 * `/start` is answered with the welcome. The owner's message that held a secret is deleted with a
 * warning and never handed on.
 */
export function decideUpdate(facts: UpdateFacts): UpdateAction {
  const { update } = facts;
  if (update.kind === "callback") {
    return decidePress(update, facts);
  }
  return update.kind === "other" ? ignore : decidePost(update, facts);
}
