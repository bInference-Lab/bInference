import type { Clock, Logger } from "@binference/core";
import type { AccessStore } from "@binference/engine";
import type { OwnerBinding, OwnerStore } from "@binference/engine/surfaces";
import type { RichLine } from "@binference/rich-text";
import { startCodeHash } from "../pairing/start-code.js";
import type { BotCalls, ButtonRows } from "./bot-calls.js";
import type { OwnerUpdate, ReplyTarget, UpdateAction } from "./decide-update.js";

/** The words the ingress sends, each under its message key. */
export type IngressWords =
  | "telegram.paired"
  | "telegram.howToPair"
  | "telegram.pairRefused"
  | "telegram.pairingEnded"
  | "telegram.secretDeleted";

/** Takes an owner update and resolves once it holds it, not after acting on it. */
export type OwnerUpdateSink = (
  update: OwnerUpdate,
  options: { readonly signal: AbortSignal },
) => Promise<void>;

/** What carrying out an {@link UpdateAction} needs. */
export interface ActionContext {
  readonly calls: BotCalls;
  readonly access: AccessStore;
  readonly owners: OwnerStore;
  readonly clock: Clock;
  readonly logger: Logger;
  /**
   * A message key's lines in the target's language, drawn from its pieces, so a command between
   * backticks shows in `code` (decision 0475).
   */
  readonly lines: (key: IngressWords, target: ReplyTarget) => readonly RichLine[];
  /** The buttons under the welcome: the views a new owner starts from, in the target's language. */
  readonly welcomeButtons: (target: ReplyTarget) => ButtonRows;
  readonly onOwnerUpdate: OwnerUpdateSink;
  /**
   * Hears that a start code bound the owner, the first or one in an earlier owner's place, with the
   * owner it replaced.
   */
  readonly onOwnerPaired: (replaced: OwnerBinding | undefined) => void;
  /**
   * Hears that a start code bound a new owner in an earlier owner's place, at once after the
   * binding is stored and before any message goes out, so the earlier owner's sessions end first.
   */
  readonly onOwnerReplaced: (replaced: OwnerBinding) => void;
}

interface Call {
  readonly signal: AbortSignal;
}

interface Line {
  readonly key: IngressWords;
  readonly target: ReplyTarget;
}

type PairAction = Extract<UpdateAction, { kind: "pair" }>;
type SecretAction = Extract<UpdateAction, { kind: "deleteSecret" }>;

async function say(context: ActionContext, line: Line, call: Call): Promise<void> {
  await context.calls.replyRich(line.target, context.lines(line.key, line.target), call);
}

// The welcome names the bot as the owner's and the first steps, with a button for each view.
async function welcome(context: ActionContext, target: ReplyTarget, call: Call): Promise<void> {
  const buttons = context.welcomeButtons(target);
  const lines = context.lines("telegram.paired", target);
  await context.calls.replyRich(target, lines, { ...call, buttons });
}

// The owner a new pairing replaced hears it in their own chat, whose id is their user id, so
// someone who paired without them knowing can be frozen out at once.
async function tellReplaced(
  replaced: OwnerBinding | undefined,
  context: ActionContext,
  call: Call,
): Promise<void> {
  if (replaced === undefined) {
    return;
  }
  context.logger.warn("telegram.owner_replaced");
  await say(context, { key: "telegram.pairingEnded", target: { chatId: replaced.userId } }, call);
}

// The code is spent before the owner is bound: a code works once even if binding fails. The earlier
// owner, if any, stays until a code is spent.
async function pair(action: PairAction, context: ActionContext, call: Call): Promise<void> {
  const codeHash = startCodeHash(action.code);
  const used = await context.access.usePairCode({ codeHash, atMs: context.clock.now() }, call);
  if (!used.ok) {
    context.logger.warn("telegram.pairing_refused");
    await say(context, { key: "telegram.pairRefused", target: action.target }, call);
    return;
  }
  const binding = { userId: action.userId, pairedAtMs: context.clock.now() };
  const replaced = await context.owners.bind(binding, call);
  if (replaced !== undefined) {
    context.onOwnerReplaced(replaced);
  }
  context.logger.info("telegram.owner_paired");
  try {
    await welcome(context, action.target, call);
  } finally {
    // The welcome goes first, then the word to the replaced owner and what waited for the owner,
    // sent or not.
    try {
      await tellReplaced(replaced, context, call);
    } finally {
      context.onOwnerPaired(replaced);
    }
  }
}

// Deleted first, so the secret leaves the chat even when the warning cannot be sent yet.
async function deleteSecret(action: SecretAction, context: ActionContext, call: Call) {
  await context.calls.deleteMessage(action.target.chatId, action.messageId, call);
  context.logger.warn("telegram.secret_deleted");
  await say(context, { key: "telegram.secretDeleted", target: action.target }, call);
}

/**
 * Carries out one decided action: pairs, tells how to pair, deletes a secret, welcomes or hands an
 * update on.
 */
export async function actOnUpdate(
  action: UpdateAction,
  context: ActionContext,
  call: Call,
): Promise<void> {
  switch (action.kind) {
    case "ignore":
      return;
    case "pair":
      await pair(action, context, call);
      return;
    case "welcome":
      await welcome(context, action.target, call);
      return;
    case "howToPair":
      await say(context, { key: "telegram.howToPair", target: action.target }, call);
      return;
    case "deleteSecret":
      await deleteSecret(action, context, call);
      return;
    case "deliver":
      await context.onOwnerUpdate(action.update, call);
      return;
  }
}
