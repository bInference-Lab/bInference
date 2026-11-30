import type { AssetRef, ChainRegistry } from "@binference/chain";
import type { JsonValue } from "@binference/core";
import type {
  AssetInfos,
  AutoOrderRequest,
  CardView,
  IntentOutcome,
  IntentRequest,
  IntentView,
  LaunchTokenRequest,
  RescueRequest,
  UnfreezeRequest,
  WebhookRuleCardRequest,
} from "@binference/protocol";
import type { DestinationChain } from "../address-book/destination-chain.js";
import { configChangeRequestDocument } from "../config-changes/config-change-quote.js";
import type { ConfigChangeRequest } from "../config-changes/config-change-quote.js";
import type { CardLine } from "../confirmations/card-line.js";
import { bridgeQuoteDocument } from "../intents/bridge-quote.js";
import type { IntentSnapshot } from "../intents/create-stored-intents.js";
import type { NamedPool } from "../intents/event-cause.schema.js";
import {
  quoteDocument,
  requestDocument,
  riskDocument,
  simulationDocument,
} from "../intents/intent-documents.schema.js";
import { paperFillOf, reasonNamedOf, settledTradeOf } from "../intents/intent-history.js";
import type { IntentRecord } from "../intents/intent-record.js";
import { rescueQuoteDocument, rescueRequest } from "../intents/rescue-quote.js";
import { revokeQuoteDocument } from "../intents/revoke-quote.js";
import { sendQuoteDocument } from "../intents/send-quote.js";
import { stakeQuoteDocument } from "../intents/stake-quote.js";
import { tokenLaunchQuoteDocument } from "../intents/token-launch-quote.js";
import { unfreezeRequestDocument } from "../intents/unfreeze-quote.js";
import { intentAssetInfos } from "../money-path/asset-infos.js";
import { autoOrderQuoteDocument, autoOrderRequestDocument } from "../orders/auto-order-quote.js";
import {
  webhookRuleCardRequestDocument,
  type WebhookRuleQuote,
  webhookRuleQuoteDocument,
} from "../webhooks/webhook-rule-quote.js";
import type { DeliveryView } from "./delivery-view-of.js";

/** What an intent was asked: a proposal's request, a rescue's, an unfreeze's or an auto order's. */
type AnyRequest =
  | IntentRequest
  | RescueRequest
  | UnfreezeRequest
  | AutoOrderRequest
  | WebhookRuleCardRequest
  | ConfigChangeRequest;

// A webhook rule's token, and what a buy spends when it names it.
function webhookRuleAssetsOf({ request }: WebhookRuleQuote): readonly AssetRef[] {
  return request.spend === undefined ? [request.token] : [request.token, request.spend];
}

// The assets a trade asks for: a sale's receive, when it leaves it to its place, is its quote's.
function tradeAssetsOf(request: AnyRequest): readonly AssetRef[] {
  if (request.kind === "swap") {
    return [request.from, request.to];
  }
  if (request.kind === "buy") {
    return [request.spend.asset, request.token];
  }
  if (request.kind !== "sell") {
    return [];
  }
  return request.receive === undefined ? [request.token] : [request.token, request.receive];
}

// A launch names what it pairs with and, once built, the token its create call makes.
function launchAssetsOf(record: IntentRecord, request: LaunchTokenRequest): readonly AssetRef[] {
  const { quote } = record;
  return quote === undefined
    ? [request.pairWith]
    : [request.pairWith, tokenLaunchQuoteDocument.decode(quote).token];
}

// What a send sends or the token a revoke frees, as its quote spells it once it has one.
function transferAssetOf(
  record: IntentRecord,
  request: Extract<AnyRequest, { kind: "send" | "revokeApproval" }>,
): AssetRef {
  const { quote } = record;
  if (request.kind === "send") {
    return quote === undefined
      ? request.amount.asset
      : sendQuoteDocument.decode(quote).amount.asset;
  }
  return quote === undefined ? request.token : revokeQuoteDocument.decode(quote).token;
}

// What a bridge sends and, once quoted, what it delivers and the coin a fill may pay instead.
function bridgeAssetsOf(
  record: IntentRecord,
  request: Extract<AnyRequest, { kind: "bridge" }>,
): readonly AssetRef[] {
  if (record.quote === undefined) {
    return [request.amount.asset];
  }
  const { amount, minOut, deliveredAsCoin } = bridgeQuoteDocument.decode(record.quote);
  return deliveredAsCoin === undefined
    ? [amount.asset, minOut.asset]
    : [amount.asset, minOut.asset, deliveredAsCoin];
}

// What a rescue moves, an auto order's token and a stake's coin, read from the kind's own quote. A
// staking card names only the chain's coin; its receipt units never show.
const quotedAssets: Readonly<Partial<Record<string, (quote: JsonValue) => readonly AssetRef[]>>> = {
  rescue: (quote) => [
    ...new Set(rescueQuoteDocument.decode(quote).moves.map(({ amount }) => amount.asset)),
  ],
  autoOrder: (quote) => [autoOrderQuoteDocument.decode(quote).request.token],
  webhookRule: (quote) => webhookRuleAssetsOf(webhookRuleQuoteDocument.decode(quote)),
  stake: (quote) => [stakeQuoteDocument.decode(quote).plan.value.asset],
  configChange: () => [],
};

// A kind whose quote is a document of its own: a rescue, an auto order and a stake list theirs, and
// a launch its pair and token; a send names what it sends and a revoke the token it frees.
// `undefined` for a trade and the kinds the money path does not route.
function ownAssetsOf(record: IntentRecord, request: AnyRequest): readonly AssetRef[] | undefined {
  if (request.kind === "send" || request.kind === "revokeApproval") {
    return [transferAssetOf(record, request)];
  }
  const quoted = quotedAssets[request.kind];
  if (quoted !== undefined && record.quote !== undefined) {
    return quoted(record.quote);
  }
  // A stake refused before its quote names the coin it asked to put in, as its least stake is.
  if (request.kind === "stake") {
    return request.amount === undefined ? [] : [request.amount.asset];
  }
  if (quoted !== undefined) {
    return [];
  }
  return request.kind === "launchToken" ? launchAssetsOf(record, request) : undefined;
}

// A trade's quote names what it spends and buys; other kinds list their assets once the money path
// runs them, and an unfreeze moves none.
function assetsOf(record: IntentRecord, request: AnyRequest): readonly AssetRef[] {
  if (request.kind === "bridge") {
    return bridgeAssetsOf(record, request);
  }
  const own = ownAssetsOf(record, request);
  if (own !== undefined) {
    return own;
  }
  const asked = tradeAssetsOf(request);
  if (asked.length === 0 || record.quote === undefined) {
    return asked;
  }
  const { amountIn, minOut } = quoteDocument.decode(record.quote);
  return [...new Set([...asked, amountIn.asset, minOut.asset])];
}

// A rescue's or an unfreeze's quote is its own document, which the view's quote does not show.
function requestOf(record: IntentRecord): AnyRequest {
  if (record.kind === "unfreeze") {
    return unfreezeRequestDocument.decode(record.request);
  }
  if (record.kind === "autoOrder") {
    return autoOrderRequestDocument.decode(record.request);
  }
  if (record.kind === "webhookRule") {
    return webhookRuleCardRequestDocument.decode(record.request);
  }
  if (record.kind === "configChange") {
    return configChangeRequestDocument.decode(record.request);
  }
  return record.kind === "rescue" ? rescueRequest : requestDocument.decode(record.request);
}

// Only a trade's quote is a `QuoteView`.
const ownQuoteKinds: ReadonlySet<string> = new Set([
  "send",
  "bridge",
  "revokeApproval",
  "rescue",
  "unfreeze",
  "autoOrder",
  "webhookRule",
  "launchToken",
  "stake",
  "registerIdentity",
  "configChange",
]);

function cardViewOf(snapshot: IntentSnapshot): CardView | undefined {
  const card = snapshot.history.cards.at(-1);
  const { record } = snapshot;
  return card === undefined
    ? undefined
    : {
        card: card.id,
        version: card.version,
        opensAt: card.openedAtMs,
        expiresAt: card.expiresAtMs,
        paper: record.isPaper,
        outsideContent: record.hasOutsideContent,
      };
}

// A paper intent's fill, or a live intent's settled trade with its transactions' hashes.
function executionOf(snapshot: IntentSnapshot): Omit<IntentOutcome, "reason"> {
  const settled = settledTradeOf(snapshot.history);
  if (settled !== undefined) {
    const { amountIn, amountOut, atMs, txHashes } = settled;
    return { txHashes, executions: [{ amountIn, amountOut, at: atMs }] };
  }
  const fill = paperFillOf(snapshot.history);
  return fill === undefined
    ? {}
    : { executions: [{ amountIn: fill.amountIn, amountOut: fill.amountOut, at: fill.atMs }] };
}

/** What a view shows beyond the stored intent: a bridge's delivery, and the chains bridges reach. */
export interface ViewReads {
  /** The bridge's delivery, once its deposit is final. */
  readonly delivery?: DeliveryView | undefined;
  /** The chains bridges deliver to, whose name a bridge's reason gives. */
  readonly destinations?: readonly DestinationChain[] | undefined;
  /** The line a live bridge's card ends with, once its deposit is final. */
  readonly bridgeReceipt?: CardLine | undefined;
  /** The line the intent's closed card ends with, and the assets it names (decision 0346). */
  readonly receipt?: { readonly line: CardLine; readonly assets: AssetInfos } | undefined;
}

// The name of the chain a bridge's reason names: the chain it bridges to.
function chainNameOf(request: AnyRequest, reads: ViewReads): string | undefined {
  const toChain = request.kind === "bridge" ? request.toChain : undefined;
  return reads.destinations?.find((destination) => destination.ref === toChain)?.name;
}

// What a staking move's reason names (decision 0327): its validator, by its name once the venue
// planned the move, the venue's least stake, and when the wallet's next unbonding part is ready.
function stakeNamesOf(snapshot: IntentSnapshot, request: AnyRequest): Partial<IntentOutcome> {
  const { record, history } = snapshot;
  if (request.kind !== "stake" || record.reason === undefined) {
    return {};
  }
  const { minStake, readyAtMs, pool } = reasonNamedOf(history) ?? {};
  const asked = request.validator === undefined ? pool : { account: request.validator };
  return {
    ...validatorNamedOf(record, asked),
    ...(minStake === undefined ? {} : { minStake }),
    ...(readyAtMs === undefined ? {} : { readyAt: readyAtMs }),
  };
}

// The validator a staking move names: the plan's, with its name, else the request's, else a
// liquid venue's pool its refusal named, with the name the venue gave it (decision 0331).
function validatorNamedOf(
  record: IntentSnapshot["record"],
  asked: NamedPool | undefined,
): Partial<IntentOutcome> {
  if (record.quote !== undefined) {
    const { plan } = stakeQuoteDocument.decode(record.quote);
    return { validator: { account: plan.validator, name: plan.validatorName } };
  }
  return asked === undefined ? {} : { validator: asked };
}

function outcomeOf(
  snapshot: IntentSnapshot,
  context: { readonly request: AnyRequest; readonly reads: ViewReads },
): IntentOutcome | undefined {
  const { reason } = snapshot.record;
  const execution = executionOf(snapshot);
  if (reason === undefined && execution.executions === undefined) {
    return undefined;
  }
  const chain = reason === undefined ? undefined : chainNameOf(context.request, context.reads);
  const firstBuyMost =
    reason === undefined ? undefined : reasonNamedOf(snapshot.history)?.firstBuyMost;
  return {
    ...(reason === undefined ? {} : { reason }),
    ...(chain === undefined ? {} : { chain }),
    ...stakeNamesOf(snapshot, context.request),
    ...(firstBuyMost === undefined ? {} : { firstBuyMost }),
    ...execution,
  };
}

// A send by name's name and the address its card showed, from its quote (decision 0308).
function resolvedNameOf(record: IntentRecord): IntentView["resolvedName"] {
  if (record.kind !== "send" || record.quote === undefined) {
    return undefined;
  }
  const { name, recipient } = sendQuoteDocument.decode(record.quote);
  return name === undefined
    ? undefined
    : { name: name.name, address: recipient, resolvedAt: name.resolvedAtMs };
}

// What the caller read beyond the stored intent: a bridge's delivery and its card's last line, and
// the line any closed card ends with.
function readFieldsOf(
  reads: ViewReads,
): Pick<IntentView, "delivery" | "bridgeReceipt" | "receipt"> {
  const { delivery, bridgeReceipt, receipt } = reads;
  return {
    ...(delivery === undefined ? {} : { delivery }),
    ...(bridgeReceipt === undefined ? {} : { bridgeReceipt }),
    ...(receipt === undefined ? {} : { receipt: receipt.line }),
  };
}

/**
 * An intent as every surface draws it (protocol spec, section 8.3): the stored record, its quote,
 * risk check and simulation, its newest card version, its outcome with the paper fill or the
 * settled trade as its execution, the info of the assets it names: the registry's, or what the
 * intent stored of an unlisted token at its proposal, a send by name's resolved name, and a
 * bridge's delivery and the line its card ends with when the caller read them, with the name of
 * the chain a bridge's reason names, and the line any closed card of it ends with, with the assets
 * that line names, when the caller read it.
 */
export function intentViewOf(
  snapshot: IntentSnapshot,
  chains: ChainRegistry,
  reads: ViewReads = {},
): IntentView {
  const { record } = snapshot;
  const request = requestOf(record);
  const card = cardViewOf(snapshot);
  const outcome = outcomeOf(snapshot, { request, reads });
  const resolvedName = resolvedNameOf(record);
  const receiptAssets = reads.receipt?.assets;
  return {
    intent: record.id,
    agent: record.agentId,
    wallet: record.walletId,
    kind: record.kind,
    state: record.state,
    request,
    ...(record.quote === undefined || ownQuoteKinds.has(record.kind)
      ? {}
      : { quote: quoteDocument.decode(record.quote) }),
    ...(record.risk === undefined ? {} : { risk: riskDocument.decode(record.risk) }),
    ...(record.simulation === undefined
      ? {}
      : { simulation: simulationDocument.decode(record.simulation) }),
    ...(card === undefined ? {} : { card }),
    ...(outcome === undefined ? {} : { outcome }),
    paper: record.isPaper,
    outsideContent: record.hasOutsideContent,
    createdAt: record.createdAtMs,
    changedAt: record.changedAtMs,
    assets: { ...intentAssetInfos(chains, record, assetsOf(record, request)), ...receiptAssets },
    ...(resolvedName === undefined ? {} : { resolvedName }),
    ...readFieldsOf(reads),
  };
}
