import {
  accountRefParts,
  type Amount,
  type AssetRef,
  assetRefParts,
  type ChainRegistry,
} from "@binference/chain";
import { type AssetInfos, unsentEndStates } from "@binference/protocol";
import type { DestinationChain } from "../address-book/destination-chain.js";
import type { BridgeStore } from "../bridges/ports.js";
import type { LiveOutcome, ReceiptTx } from "../confirmations/card-closing.js";
import { requestDocument } from "../intents/intent-documents.schema.js";
import { type IntentHistory, reasonNamedOf, settledTradeOf } from "../intents/intent-history.js";
import type { IntentRecord } from "../intents/intent-record.js";
import { rescueQuoteDocument } from "../intents/rescue-quote.js";
import { tokenLaunchQuoteDocument } from "../intents/token-launch-quote.js";
import { intentAssetInfos } from "../money-path/asset-infos.js";
import type { InstallStore, TransactionStore } from "../ports.js";
import { bridgeReceiptOf } from "./bridge-receipt.js";
import { reasonValuesOf } from "./reason-values.js";
import { receiptTxOf } from "./receipt-tx.js";

/** How a confirmed live intent ended on chain, with the assets its receipt names. */
export interface LiveReceipt {
  readonly outcome: LiveOutcome;
  readonly assets: AssetInfos;
}

/**
 * What a live receipt reads: the intent, its history, its transactions and the registry; for a
 * bridge, its delivery, the install's wallets, whose label a refund names, and the chains bridges
 * deliver to, whose explorer a delivery links to.
 */
export interface LiveReceiptSource {
  readonly record: IntentRecord;
  readonly history: IntentHistory;
  readonly transactions: Pick<TransactionStore, "ofIntent">;
  readonly chains: ChainRegistry;
  readonly bridges?: Pick<BridgeStore, "get"> | undefined;
  readonly install: Pick<InstallStore, "read">;
  readonly destinations?: readonly DestinationChain[] | undefined;
}

// A trade that reconciled: what it sold and bought; a launch: its token, and its first buy's.
function reconciledOf(source: LiveReceiptSource): LiveReceipt | undefined {
  const { record, history, chains } = source;
  const settled = settledTradeOf(history);
  const hash = settled?.txHashes.at(-1);
  if (settled === undefined || hash === undefined) {
    return undefined;
  }
  const { amountIn, amountOut } = settled;
  const tx = receiptTxOf(chains, assetRefParts(amountIn.asset).chain, hash);
  // An unstake took out the coin it reconciled with, which a claim can take from its ready time.
  const readyAtMs = record.kind === "stake" ? reasonNamedOf(history)?.readyAtMs : undefined;
  if (readyAtMs !== undefined) {
    const outcome = { kind: "unstaked", amount: amountOut, readyAtMs, tx } as const;
    return { outcome, assets: intentAssetInfos(chains, record, [amountOut.asset]) };
  }
  const fill = { amountIn, amountOut };
  const assets = intentAssetInfos(chains, record, [amountIn.asset, amountOut.asset]);
  if (record.kind !== "launchToken") {
    return { outcome: { kind: "filled", fill, tx }, assets };
  }
  const outcome = launchedOf(record, { amountOut, tx });
  return { outcome, assets: { ...assets, ...intentAssetInfos(chains, record, [outcome.token]) } };
}

// A launch's token, and its first buy: what the request names, which the create call pays exactly
// (decision 0235), since the settled spend holds the launch fee too, and what it got, which is
// none of the token when the buy bought nothing (Flap's first buy has no minimum, decision 0270).
function launchedOf(
  record: IntentRecord,
  settled: { readonly amountOut: Amount; readonly tx: ReceiptTx },
): Extract<LiveOutcome, { readonly kind: "launched" }> {
  const { amountOut, tx } = settled;
  const request = requestDocument.decode(record.request);
  const spend = request.kind === "launchToken" ? request.firstBuy : undefined;
  const token: AssetRef =
    record.quote === undefined
      ? amountOut.asset
      : tokenLaunchQuoteDocument.decode(record.quote).token;
  if (spend === undefined) {
    return { kind: "launched", token, tx };
  }
  const got = amountOut.asset === token ? amountOut : { asset: token, base: 0n };
  return { kind: "launched", token, fill: { amountIn: spend, amountOut: got }, tx };
}

// A live intent that reconciled with no trade to show, such as a send or a rescue, or a launch with
// none recorded: its last transaction. `undefined` when it sent none.
async function landedOf(
  source: LiveReceiptSource,
  call: { readonly signal: AbortSignal },
): Promise<LiveReceipt | undefined> {
  const { record, transactions, chains } = source;
  const last = (await transactions.ofIntent(record.id, call)).at(-1);
  return last === undefined
    ? undefined
    : {
        outcome: {
          kind: "landed",
          tx: receiptTxOf(chains, accountRefParts(last.account).chain, last.hash),
        },
        assets: {},
      };
}

// An identity registration that reconciled with the id its registry read back (decision 0335),
// linked to its transaction; one that stored no id shows as landed.
function registeredOf(
  source: LiveReceiptSource,
  landed: LiveReceipt | undefined,
): LiveReceipt | undefined {
  const agentId = reasonNamedOf(source.history)?.identityId;
  if (source.record.kind !== "registerIdentity" || agentId === undefined || landed === undefined) {
    return undefined;
  }
  const { outcome } = landed;
  return outcome.kind === "landed"
    ? { outcome: { kind: "registered", agentId, tx: outcome.tx }, assets: {} }
    : undefined;
}

// Each asset once, its amounts summed, in the order the assets first came.
function summed(amounts: readonly Amount[]): readonly Amount[] {
  const sums = new Map<AssetRef, bigint>();
  for (const { asset, base } of amounts) {
    sums.set(asset, (sums.get(asset) ?? 0n) + base);
  }
  return [...sums].map(([asset, base]: readonly [AssetRef, bigint]) => ({ asset, base }));
}

// A rescue that reconciled: what each send that landed moved, and the rescue address it went to,
// linked to its last transaction.
async function rescuedOf(
  source: LiveReceiptSource,
  call: { readonly signal: AbortSignal },
): Promise<LiveReceipt | undefined> {
  const { record, transactions, chains } = source;
  if (record.kind !== "rescue" || record.quote === undefined) {
    return undefined;
  }
  const { rescue, moves } = rescueQuoteDocument.decode(record.quote);
  const sent = await transactions.ofIntent(record.id, call);
  const landed = new Set(sent.filter((tx) => tx.state === "final").map((tx) => tx.step));
  const [first, ...rest] = summed(moves.filter((_, step) => landed.has(step)).map((m) => m.amount));
  const last = sent.at(-1);
  if (first === undefined || last === undefined) {
    return undefined;
  }
  const moved = [first, ...rest] as const;
  const tx = receiptTxOf(chains, accountRefParts(last.account).chain, last.hash);
  const assets = intentAssetInfos(
    chains,
    record,
    moved.map((amount) => amount.asset),
  );
  return { outcome: { kind: "rescued", moved, rescue, tx }, assets };
}

// A live intent that reconciled: its trade, an identity's id, its last transaction, or done.
async function reconciledReceiptOf(
  source: LiveReceiptSource,
  call: { readonly signal: AbortSignal },
): Promise<LiveReceipt> {
  const rescued = await rescuedOf(source, call);
  if (rescued !== undefined) {
    return rescued;
  }
  const landed = reconciledOf(source) ?? (await landedOf(source, call));
  return registeredOf(source, landed) ?? landed ?? doneAlone;
}

// A confirmed intent that reconciled with nothing sent on chain, such as an auto order's card
// whose order can no longer be drawn.
const doneAlone: LiveReceipt = { outcome: { kind: "done" }, assets: {} };

// A confirmed intent that ended before anything was sent: why, when it stored a reason, with what
// its words name, such as a send by name's name or a staking move's validator and least stake.
function unsentOf(source: LiveReceiptSource): LiveReceipt {
  const { record, history, chains } = source;
  const { reason } = record;
  if (reason === undefined) {
    return { outcome: { kind: "unsent" }, assets: {} };
  }
  const values = reasonValuesOf(record, history);
  const named = Object.values(values).flatMap((value) =>
    value.type === "amount" ? [value.amount.asset] : [],
  );
  const assets = named.length === 0 ? {} : intentAssetInfos(chains, record, named);
  return { outcome: { kind: "refused", reason, values }, assets };
}

// A live intent that failed on chain: its reason, and its last transaction; a token launch whose
// lock of its token's address landed, the lock's fee, which stays spent (decision 0480).
async function failedOf(
  source: LiveReceiptSource,
  call: { readonly signal: AbortSignal },
): Promise<LiveReceipt | undefined> {
  const { record, transactions, chains, history } = source;
  const last = (await transactions.ofIntent(record.id, call)).at(-1);
  if (last === undefined || record.reason === undefined) {
    return undefined;
  }
  const tx = receiptTxOf(chains, accountRefParts(last.account).chain, last.hash);
  const failed = { kind: "failed", reason: record.reason, tx } as const;
  const lockFee = record.kind === "launchToken" ? reasonNamedOf(history)?.lockFee : undefined;
  return lockFee === undefined
    ? { outcome: failed, assets: {} }
    : {
        outcome: { ...failed, lockFee },
        assets: intentAssetInfos(chains, record, [lockFee.asset]),
      };
}

/**
 * How a confirmed live intent ended, once it did (spec 4, section 3.5): `reconciled` with the
 * trade it recorded, as landed with none, or as done with nothing sent; `failed_onchain` with its
 * reason; each with its last transaction's explorer link, or its hash on a chain the registry
 * lists no explorer for; an end before anything was sent, with
 * its reason when it stored one, which a paper intent that ended before its fill gives too; and
 * `unknown_after_send` while the chain is read. A bridge says where it stands from its final
 * deposit on (section 3.9): on its way, then delivered or paid back. `undefined` for any other
 * paper intent and one still on its way.
 */
export async function liveReceiptOf(
  source: LiveReceiptSource,
  call: { readonly signal: AbortSignal },
): Promise<LiveReceipt | undefined> {
  const { record } = source;
  if (unsentEndStates.has(record.state)) {
    return unsentOf(source);
  }
  if (record.isPaper) {
    return undefined;
  }
  const bridged = record.kind === "bridge" ? await bridgeReceiptOf(source, call) : undefined;
  if (bridged !== undefined) {
    return bridged;
  }
  if (record.state === "reconciled") {
    return reconciledReceiptOf(source, call);
  }
  if (record.state === "failed_onchain") {
    return failedOf(source, call);
  }
  return record.state === "unknown_after_send"
    ? { outcome: { kind: "unknown" }, assets: {} }
    : undefined;
}
