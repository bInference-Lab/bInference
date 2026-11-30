import type { Id } from "@binference/core";
import type { AssetInfos } from "@binference/protocol";
import type { DestinationChain } from "../address-book/destination-chain.js";
import type { BridgeStore } from "../bridges/ports.js";
import type { CardClosing } from "../confirmations/card-closing.js";
import type { Card } from "../confirmations/draw-card.js";
import type { CardCloseReason, CardRecord } from "../intents/card-record.js";
import { closingOf, type IntentHistory } from "../intents/intent-history.js";
import type { IntentRecord } from "../intents/intent-record.js";
import type { OrderStore } from "../orders/ports.js";
import type { TransactionStore } from "../ports.js";
import type { WebhookRuleStore } from "../webhooks/ports.js";
import { type CardSummary, type CardSummaryReads, cardSummaryOf } from "./card-summary.js";
import { drawStoredCard } from "./draw-stored-card.js";
import { type LiveReceipt, liveReceiptOf } from "./live-receipt.js";
import { type PaperReceipt, paperReceiptOf } from "./paper-receipt.js";
import { type WrittenReceipt, writtenReceiptOf } from "./written-receipt.js";

/** One card version, named by its intent and its id, as `card/opened` names it. */
export interface CardVersionRef {
  readonly intent: Id<"int">;
  readonly card: Id<"crd">;
}

/** An open card version as a button surface shows it. */
export interface CardShowing {
  readonly intent: Id<"int">;
  /** The card version as the engine draws it. */
  readonly card: Card;
  /** The random reference its buttons carry (spec 4, section 2). */
  readonly callbackRef: string;
  /** Every asset the card names, with its symbol, decimals and verdict. */
  readonly assets: AssetInfos;
}

/** An intent's open card version as the engine draws it, for a surface without buttons. */
export interface DrawnCard {
  readonly intent: Id<"int">;
  readonly cardId: Id<"crd">;
  readonly card: Card;
  /** Every asset the card names, with its symbol, decimals and verdict. */
  readonly assets: AssetInfos;
}

/** A card version that closed with a receipt, and what its copies become. */
export interface CardSettling {
  /** The card version's callback reference. */
  readonly ref: string;
  readonly closing: CardClosing;
  /** The fill of a confirmed paper intent, which its receipt shows. */
  readonly paper?: PaperReceipt;
  /**
   * How a confirmed live intent ended on chain, once it did, or how a confirmed intent, paper too,
   * ended before anything was sent or filled, which its receipt shows.
   */
  readonly live?: LiveReceipt;
  /** What a confirmed intent with nothing to send took effect as, which its receipt shows. */
  readonly written?: WrittenReceipt;
  /**
   * What the closed card version confirmed, which a surface that keeps it above the receipt adds
   * from {@link CardShowings.summary}; `settled` never draws it.
   */
  readonly summary?: CardSummary;
}

/** Reads card versions as button surfaces show them, from open card to receipt. */
export interface CardShowings {
  /**
   * The card version drawn from the stored intent while it is open. `undefined` once it closed,
   * for a version without a callback reference, or for an intent the engine draws no card for.
   */
  opened(
    ref: CardVersionRef,
    options: { readonly signal: AbortSignal },
  ): Promise<CardShowing | undefined>;
  /**
   * The intent's newest card version drawn from the stored intent while it is open, with or
   * without a callback reference. `undefined` once it closed, for an intent with no card, and for
   * an intent the engine draws no card for.
   */
  newest(
    intent: Id<"int">,
    options: { readonly signal: AbortSignal },
  ): Promise<DrawnCard | undefined>;
  /**
   * The receipt of the intent's newest card version that an answer or the timer closed. A
   * confirmed paper intent settles once it recorded its fill, with the fill, a confirmed live one
   * settles again once it ended on chain, with how, and an unfreeze or an auto order's card once it
   * took effect, with what. `undefined` before a paper fill, for an intent with no such version,
   * and for a version without a callback reference. It draws no summary, so every intent view
   * that reads it pays nothing for one.
   */
  settled(
    intent: Id<"int">,
    options: { readonly signal: AbortSignal },
  ): Promise<CardSettling | undefined>;
  /**
   * The summary of what the intent's newest card version that an answer or the timer closed
   * confirmed, drawn from the stored intent, also before a paper fill; only a surface that keeps
   * it above the receipt asks for it. `undefined` for an intent with no such version, and for a
   * card the engine no longer draws.
   */
  summary(
    intent: Id<"int">,
    options: { readonly signal: AbortSignal },
  ): Promise<CardSummary | undefined>;
  /**
   * Every card that waits for the owner's answer, its open version drawn with its callback
   * reference, oldest first and at most {@link maxWaitingCards}: what the owner may still cancel.
   */
  waiting(options: { readonly signal: AbortSignal }): Promise<readonly CardShowing[]>;
}

/**
 * The most waiting cards {@link CardShowings.waiting} reads at once. A trade card waits a minute
 * and any other ten, so more than this many is an agent that floods the owner; the oldest come
 * first, and the rest stay open on their other copies until they expire.
 */
export const maxWaitingCards = 20;

/** What {@link createCardShowings} reads. */
export interface CardShowingsOptions extends CardSummaryReads {
  /** The auto orders, whose receipt says whether the order a card confirmed became active. */
  readonly orders: Pick<OrderStore, "byIntent">;
  /** The webhook rules, whose receipt says whether the rule a card confirmed became active. */
  readonly webhookRules: Pick<WebhookRuleStore, "byIntent">;
  /** Each intent's transactions, whose last one a live receipt links to. */
  readonly transactions: Pick<TransactionStore, "ofIntent">;
  /** Each bridge's delivery, which its receipt shows once a read settled it (decision 0297). */
  readonly bridges?: Pick<BridgeStore, "get">;
  /** The chains bridges deliver to, whose explorer a delivery's receipt links to. */
  readonly destinations?: readonly DestinationChain[] | undefined;
}

interface Call {
  readonly signal: AbortSignal;
}

const withReceipt: ReadonlySet<CardCloseReason> = new Set(["confirmed", "denied", "expired"]);

async function versionOf(
  options: CardShowingsOptions,
  ref: CardVersionRef,
  call: Call,
): Promise<CardRecord | undefined> {
  const cards = await options.intents.cards(ref.intent, call);
  return cards.find((card) => card.id === ref.card);
}

async function opened(
  options: CardShowingsOptions,
  ref: CardVersionRef,
  call: Call,
): Promise<CardShowing | undefined> {
  const record = await options.intents.get(ref.intent, call);
  const card = await versionOf(options, ref, call);
  if (record === undefined || card?.callbackRef === undefined || card.closedAtMs !== undefined) {
    return undefined;
  }
  const drawn = await drawStoredCard(options, { record, card }, call);
  return drawn === undefined
    ? undefined
    : { intent: ref.intent, callbackRef: card.callbackRef, ...drawn };
}

async function newest(
  options: CardShowingsOptions,
  intent: Id<"int">,
  call: Call,
): Promise<DrawnCard | undefined> {
  const [record, cards] = await Promise.all([
    options.intents.get(intent, call),
    options.intents.cards(intent, call),
  ]);
  const card = cards.at(-1);
  if (record === undefined || card === undefined || card.closedAtMs !== undefined) {
    return undefined;
  }
  const drawn = await drawStoredCard(options, { record, card }, call);
  return drawn === undefined ? undefined : { intent, cardId: card.id, ...drawn };
}

// The newest card version an answer or the timer closed with a receipt.
function receiptCardOf(cards: readonly CardRecord[]): CardRecord | undefined {
  return cards.findLast(
    (stored) => stored.closeReason !== undefined && withReceipt.has(stored.closeReason),
  );
}

// What followed a confirmation, which the receipt shows: a paper fill, what took effect, or how a
// live intent ended. Nothing before a paper fill or an end.
async function followedBy(
  options: CardShowingsOptions,
  source: {
    readonly record: IntentRecord;
    readonly history: IntentHistory;
  },
  call: Call,
): Promise<Pick<CardSettling, "paper" | "written" | "live"> | undefined> {
  const { record, history } = source;
  const { chains, orders, webhookRules, agents, transactions } = options;
  const paper = paperReceiptOf({ record, history }, chains);
  if (paper !== undefined) {
    return { paper };
  }
  const written = await writtenReceiptOf({ record, orders, webhookRules, agents, chains }, call);
  if (written !== undefined) {
    return { written };
  }
  const { bridges, install, destinations } = options;
  const live = await liveReceiptOf(
    { record, history, transactions, chains, bridges, install, destinations },
    call,
  );
  return live === undefined ? undefined : { live };
}

async function settled(
  options: CardShowingsOptions,
  intent: Id<"int">,
  call: Call,
): Promise<CardSettling | undefined> {
  const { intents } = options;
  const [record, events, cards] = await Promise.all([
    intents.get(intent, call),
    intents.events(intent, call),
    intents.cards(intent, call),
  ]);
  const card = receiptCardOf(cards);
  const closing = closingOf({ events, cards });
  if (record === undefined || card?.callbackRef === undefined || closing === undefined) {
    return undefined;
  }
  const followed = await followedBy(options, { record, history: { events, cards } }, call);
  // A confirmed paper intent fills right after; its receipt waits to show the fill.
  const isFilling = record.isPaper && closing.outcome === "confirmed";
  if (isFilling && followed === undefined) {
    return undefined;
  }
  return { ref: card.callbackRef, closing, ...followed };
}

async function summary(
  options: CardShowingsOptions,
  intent: Id<"int">,
  call: Call,
): Promise<CardSummary | undefined> {
  const [record, cards] = await Promise.all([
    options.intents.get(intent, call),
    options.intents.cards(intent, call),
  ]);
  const card = receiptCardOf(cards);
  return record === undefined || card === undefined
    ? undefined
    : cardSummaryOf(options, { record, card }, call);
}

async function waiting(options: CardShowingsOptions, call: Call): Promise<readonly CardShowing[]> {
  const query = { states: ["awaiting_confirmation"], limit: maxWaitingCards } as const;
  const records = await options.intents.list(query, call);
  const shown = await Promise.all(
    records.map(async (record) => {
      const last = (await options.intents.cards(record.id, call)).slice(-1);
      return Promise.all(
        last.map(async (card) => opened(options, { intent: record.id, card: card.id }, call)),
      );
    }),
  );
  return shown.flat().filter((showing) => showing !== undefined);
}

/**
 * Creates the {@link CardShowings} over the intent and agent stores: each card version is drawn
 * from the stored intent with the info of the assets it names, the registry's or what the intent
 * stored of an unlisted token at its proposal (decision 0199), and a closed version
 * settles with the intent's closing and what followed it; the summary of what it confirmed is
 * drawn only when asked for.
 */
export function createCardShowings(options: CardShowingsOptions): CardShowings {
  return {
    opened: async (ref, call) => opened(options, ref, call),
    newest: async (intent, call) => newest(options, intent, call),
    settled: async (intent, call) => settled(options, intent, call),
    summary: async (intent, call) => summary(options, intent, call),
    waiting: async (call) => waiting(options, call),
  };
}
