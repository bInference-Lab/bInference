import type { AccountRef, Amount, AssetRef, TxHash } from "@binference/chain";
import type { IntentReason } from "../intents/intent-reason.js";
import { type CardAction, type CardActionFacts, orderTermsOf } from "./card-action.js";
import type { Answerer } from "./card-answer.js";
import type { CardLine, CardValue } from "./card-line.js";
import { type CardPayee, payeeValue } from "./send-card-lines.js";
import { type WebhookRuleAction, webhookRuleSummary } from "./webhook-rule-card-lines.js";

/**
 * How a card closed: the first answer, Confirm or Cancel, or its timer. Every copy of the card on
 * every surface becomes the receipt of this closing.
 */
export type CardClosing =
  | {
      readonly outcome: "confirmed" | "denied";
      readonly answeredBy: Answerer;
      readonly atMs: number;
    }
  | { readonly outcome: "expired"; readonly atMs: number };

/** What a paper intent sold and bought at its confirmed quote, as its receipt shows the fill. */
export interface ReceiptFill {
  readonly amountIn: Amount;
  readonly amountOut: Amount;
}

/** What a fill sold and bought, as the `{result}` of a receipt shows it. */
export function receiptResult(fill: ReceiptFill): CardValue {
  const line: CardLine = {
    key: "receipt.result",
    values: {
      sold: { type: "amount", amount: fill.amountIn },
      bought: { type: "amount", amount: fill.amountOut },
    },
  };
  return { type: "line", line };
}

/**
 * Where a receipt points for the last transaction an intent sent: its page on the first block
 * explorer the chain registry lists, or its hash when the registry lists none for the chain.
 */
export type ReceiptTx = { readonly explorerLink: string } | { readonly hash: TxHash };

/**
 * How a confirmed live intent ended on chain, as its receipt shows it (spec 4, section 3.5): a
 * trade that filled, with what it sold and bought; a token launch that landed, with its new token
 * and, with a first buy, what that sold and bought; any other intent that landed, such as a send
 * or a rescue; one that failed on chain, with its reason; each with its last transaction. One that
 * reconciled with nothing sent is done; one that ended before anything was sent gives its reason
 * when it stored one; one whose fate is not known yet says so. A bridge says where its delivery
 * stands ({@link BridgeOutcome}).
 */
export type LiveOutcome =
  | { readonly kind: "filled"; readonly fill: ReceiptFill; readonly tx: ReceiptTx }
  | {
      readonly kind: "launched";
      readonly token: AssetRef;
      readonly fill?: ReceiptFill;
      readonly tx: ReceiptTx;
    }
  | { readonly kind: "landed"; readonly tx: ReceiptTx }
  | { readonly kind: "done" }
  | {
      readonly kind: "refused";
      readonly reason: IntentReason;
      /**
       * What its reason's words name: a send by name's name (decision 0308), a staking move's
       * validator, least stake and next ready time (decision 0327).
       */
      readonly values?: CardLine["values"];
    }
  | { readonly kind: "unsent" }
  | { readonly kind: "unknown" }
  | {
      readonly kind: "failed";
      readonly reason: IntentReason;
      readonly tx: ReceiptTx;
      /** What a token launch's lock paid before its create call failed, which stays spent. */
      readonly lockFee?: Amount;
    }
  /** An unstake that landed: the coin it took out, and when a claim can take it (decision 0327). */
  | {
      readonly kind: "unstaked";
      readonly amount: Amount;
      readonly readyAtMs: number;
      readonly tx: ReceiptTx;
    }
  /** An identity registration that reconciled: the id its registry gave (decision 0335). */
  | { readonly kind: "registered"; readonly agentId: string; readonly tx: ReceiptTx }
  /** A rescue that reconciled: what its landed sends moved, each asset once, and where to. */
  | {
      readonly kind: "rescued";
      readonly moved: readonly [Amount, ...Amount[]];
      readonly rescue: AccountRef;
      readonly tx: ReceiptTx;
    }
  | BridgeOutcome;

/**
 * Where a bridge stands once its deposit is final (spec 4, section 3.9): on its way, with the
 * chain it left by the registry's name, its destination's, the minutes it expects and its
 * deposit; delivered, with who received what and the transaction that paid them on the
 * destination chain; or paid back, by its venue, with what came back to which wallet and the
 * transaction that paid it on the source chain.
 */
export type BridgeOutcome =
  | {
      readonly kind: "bridgeSent";
      readonly fromChain: string;
      readonly chain: string;
      readonly minutes: number;
      readonly tx: ReceiptTx;
    }
  | {
      readonly kind: "bridgeDelivered";
      readonly chain: string;
      readonly recipient: AccountRef;
      /** The recipient's label in the address book, or that it is the rescue address. */
      readonly payee: CardPayee;
      readonly received: Amount;
      readonly tx: ReceiptTx;
    }
  | {
      readonly kind: "bridgeRefunded";
      readonly venue: string;
      readonly amount: Amount;
      /** The label of the wallet the venue paid back. */
      readonly wallet: string;
      readonly tx: ReceiptTx;
    };

/**
 * What a confirmed intent with nothing to send took effect as (spec 4, section 3.5): an unfreeze,
 * with the agents its card named; an auto order's card, with the order it made active; a webhook
 * rule's card, with the rule it made active; or why the order or rule did not start, as when it
 * expired before the tap.
 */
export type WrittenOutcome =
  | ({ readonly kind: "unfrozen" } & CardActionFacts["unfreeze"])
  | {
      readonly kind: "orderActive";
      readonly order: CardAction<"autoOrder">;
      readonly isPaper: boolean;
    }
  | { readonly kind: "ruleActive"; readonly rule: WebhookRuleAction }
  | { readonly kind: "configChanged"; readonly keyCount: number; readonly restartNeeded: boolean }
  | { readonly kind: "orderUnstarted"; readonly why: "expired" | "cancelled" };

/**
 * What followed a confirmation that the receipt shows: a paper fill, a live outcome, or what an
 * intent with nothing to send took effect as.
 */
export type ReceiptAfter =
  | { readonly kind: "paper"; readonly fill: ReceiptFill }
  | LiveOutcome
  | WrittenOutcome;

const text = (value: string): CardValue => ({ type: "text", text: value });

// The `{explorerLink}` of a receipt: the explorer page whole, or `receipt.tx` with the hash.
function txValue(tx: ReceiptTx): CardValue {
  return "explorerLink" in tx
    ? text(tx.explorerLink)
    : { type: "line", line: { key: "receipt.tx", values: { txHash: text(tx.hash) } } };
}
const choice = (value: string): CardValue => ({ type: "choice", choice: value });

function launchedLine(outcome: AfterOf<"launched">): CardLine {
  const token: CardValue = { type: "asset", asset: outcome.token };
  const explorerLink = txValue(outcome.tx);
  return outcome.fill === undefined
    ? { key: "receipt.launchedAlone", values: { token, explorerLink } }
    : {
        key: "receipt.launched",
        values: { token, result: receiptResult(outcome.fill), explorerLink },
      };
}

// The receipt of what followed a confirmation: the paper fill, or how the live intent ended.
const reasonLine = (reason: IntentReason, values: CardLine["values"] = {}): CardValue => ({
  type: "line",
  line: { key: `reason.${reason}`, values },
});

// A rescue names this many of the assets it moved, then how many more.
const listedMoves = 5;

// What a rescue moved, as one value: `0.5 BNB, 12 USDT`, the first five and how many more.
function movedValue(moved: readonly [Amount, ...Amount[]], listed = 1): CardValue {
  const [first, ...rest] = moved;
  const amount: CardValue = { type: "amount", amount: first };
  const [next, ...after] = rest;
  if (next === undefined) {
    return amount;
  }
  const others = { amount, count: { type: "count", count: rest.length } } as const;
  return listed >= listedMoves
    ? { type: "line", line: { key: "receipt.movedAndOthers", values: others } }
    : {
        type: "line",
        line: {
          key: "receipt.movedAnd",
          values: { amount, more: movedValue([next, ...after], listed + 1) },
        },
      };
}

/** What follows a confirmation, by its kind. */
type AfterOf<K extends ReceiptAfter["kind"]> = Extract<ReceiptAfter, { readonly kind: K }>;

// The receipt line of each kind of what followed a confirmation.
const afterLines: { readonly [K in ReceiptAfter["kind"]]: (after: AfterOf<K>) => CardLine } = {
  paper: (after) => paperFillLine(after.fill),
  filled: (after) => ({
    key: "receipt.filled",
    values: { result: receiptResult(after.fill), explorerLink: txValue(after.tx) },
  }),
  launched: (after) => launchedLine(after),
  landed: (after) => ({
    key: "receipt.landed",
    values: { explorerLink: txValue(after.tx) },
  }),
  failed: (after) =>
    after.lockFee === undefined
      ? {
          key: "receipt.failed",
          values: { reason: reasonLine(after.reason), explorerLink: txValue(after.tx) },
        }
      : {
          key: "receipt.launchFailed",
          values: {
            lockFee: { type: "amount", amount: after.lockFee },
            explorerLink: txValue(after.tx),
          },
        },
  done: () => ({ key: "receipt.done", values: {} }),
  refused: (after) => ({
    key: "receipt.refused",
    values: { reason: reasonLine(after.reason, after.values) },
  }),
  unsent: () => ({ key: "receipt.unsent", values: {} }),
  unknown: () => ({ key: "receipt.unknown", values: {} }),
  bridgeSent: (after) => ({
    key: "receipt.bridgeSent",
    values: {
      fromChain: text(after.fromChain),
      chain: text(after.chain),
      minutes: { type: "count", count: after.minutes },
      explorerLink: txValue(after.tx),
    },
  }),
  bridgeDelivered: (after) => ({
    key: "receipt.bridgeDelivered",
    values: {
      chain: text(after.chain),
      recipient: payeeValue(after.recipient, after.payee),
      received: { type: "amount", amount: after.received },
      explorerLink: txValue(after.tx),
    },
  }),
  bridgeRefunded: (after) => ({
    key: "receipt.bridgeRefunded",
    values: {
      venue: text(after.venue),
      amount: { type: "amount", amount: after.amount },
      wallet: text(after.wallet),
      explorerLink: txValue(after.tx),
    },
  }),
  unstaked: (after) => ({
    key: "receipt.unstaked",
    values: {
      amount: { type: "amount", amount: after.amount },
      readyAt: { type: "dateTime", atMs: after.readyAtMs },
      explorerLink: txValue(after.tx),
    },
  }),
  rescued: (after) => ({
    key: "receipt.rescued",
    values: {
      address: { type: "account", account: after.rescue },
      moved: movedValue(after.moved),
      explorerLink: txValue(after.tx),
    },
  }),
  registered: (after) => ({
    key: "receipt.identity",
    values: { agentId: text(after.agentId), explorerLink: txValue(after.tx) },
  }),
  unfrozen: (after) =>
    after.scope === "agent"
      ? { key: "receipt.unfrozenAgent", values: { agent: text(after.agent) } }
      : {
          key: "receipt.unfrozenAll",
          values: { count: { type: "count", count: after.agentCount } },
        },
  orderActive: ({ order, isPaper }) => ({
    key: "receipt.orderActive",
    values: {
      mode: choice(isPaper ? "paper" : "live"),
      ...orderTermsOf(order),
      expiry: { type: "dateTime", atMs: order.expiresAtMs },
    },
  }),
  ruleActive: ({ rule }) => ({
    key: "receipt.webhookRuleActive",
    values: {
      name: text(rule.name),
      summary: { type: "line", line: webhookRuleSummary(rule) },
      expiry: { type: "dateTime", atMs: rule.expiresAtMs },
    },
  }),
  orderUnstarted: ({ why }) => ({ key: "receipt.orderUnstarted", values: { why: choice(why) } }),
  configChanged: ({ keyCount, restartNeeded }) => ({
    key: "receipt.configChanged",
    values: {
      count: { type: "count", count: keyCount },
      restart: choice(restartNeeded ? "yes" : "no"),
    },
  }),
};

/** The receipt line of what followed a confirmation, whichever surface answered the card. */
export function receiptAfterLine<K extends ReceiptAfter["kind"]>(after: AfterOf<K>): CardLine {
  const draw: (after: AfterOf<K>) => CardLine = afterLines[after.kind];
  return draw(after);
}

/** The receipt of a paper fill, flagged as paper. */
export function paperFillLine(fill: ReceiptFill): CardLine {
  return { key: "receipt.paper", values: { result: receiptResult(fill) } };
}

/**
 * The receipt line a card becomes when it closes (spec 4, section 3.5). A confirmed intent passes
 * what followed: a paper intent its paper fill, flagged as paper, a live intent how it ended on
 * chain, once it did, and an intent with nothing to send what it took effect as; until then a
 * confirmed card says it is sending.
 */
export function receiptLine(closing: CardClosing, after?: ReceiptAfter): CardLine {
  if (closing.outcome === "expired") {
    return { key: "receipt.expired", values: {} };
  }
  const surface: CardValue = { type: "choice", choice: closing.answeredBy.surface };
  if (closing.outcome === "denied") {
    return { key: "receipt.denied", values: { surface } };
  }
  return after === undefined
    ? { key: "receipt.confirmed", values: { surface, time: { type: "time", atMs: closing.atMs } } }
    : receiptAfterLine(after);
}
