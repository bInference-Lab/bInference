import { fillGrantLifetimeMs } from "@binference/chain";
import type { Id } from "@binference/core";
import { isFillAuthorization } from "../intents/authorization.js";
import { cardExpiresAt, closesTooSoon } from "../intents/card-rules.js";
import type { IntentSnapshot } from "../intents/create-stored-intents.js";
import type { IntentRecord } from "../intents/intent-record.js";
import { noticePush } from "../pushes/notice-push.js";
import { bridgeQuoteOf, recheckBridge } from "./bridge-queue-check.js";
import { type ExecutorParts, moveIntent } from "./executor-run.js";
import { launchLapsedNotice } from "./launch-unsent-notice.js";

/** The owner's notice of a trade whose confirmation ran out before it was sent (decision 0120). */
const lapsedNoticeKey = "notice.confirmationLapsed";

// When what authorized a confirmed intent runs out: the owner's confirmation, the auto grant, which
// lasts the card lifetime its kind would have had, or an order fill's grant, a trade card's 60
// seconds whatever the card settings say (decisions 0210 and 0211).
function expiryOf(snapshot: IntentSnapshot): number | undefined {
  const { record, history, stored } = snapshot;
  const { authorizedBy } = stored.status;
  if (authorizedBy === undefined) {
    return stored.confirmation?.expiresAtMs;
  }
  const confirmed = history.events.find((event) => event.toState === "confirmed");
  if (confirmed === undefined) {
    return undefined;
  }
  return isFillAuthorization(authorizedBy)
    ? confirmed.atMs + fillGrantLifetimeMs
    : cardExpiresAt(record.kind, confirmed.atMs, stored.cards);
}

/**
 * Moves one confirmed live intent whose confirmation or auto grant ran out to `expired`, and tells
 * the owner with `notice.confirmationLapsed` (decision 0120); nothing is signed. Answers whether
 * it still waits for a queue: `false` once it expired, or when it is no longer `confirmed`.
 */
export async function expireIfLapsed(
  parts: ExecutorParts,
  intent: Id<"int">,
  signal: AbortSignal,
): Promise<boolean> {
  const snapshot = await parts.stored.snapshot(intent, { signal });
  if (snapshot?.record.state !== "confirmed") {
    return false;
  }
  const { record } = snapshot;
  const expiresAtMs = expiryOf(snapshot);
  if (expiresAtMs === undefined || parts.clock.now() < expiresAtMs) {
    return true;
  }
  const expired = await moveIntent({ parts, signal }, snapshot, {
    type: "authorization_lapsed",
    expiresAtMs,
  });
  if (expired === undefined) {
    return true;
  }
  parts.log.warn("executor.lapsed", { intentId: record.id });
  parts.publish(noticePush(await lapsedNoticeOf(parts, snapshot, signal)));
  return false;
}

// How the notice of a lapsed intent names it: a send, a launch, or a trade for any other.
const lapsedKinds: Readonly<Partial<Record<IntentRecord["kind"], string>>> = {
  send: "send",
  launchToken: "launch",
};

// What the owner hears of a lapsed intent: a bridge with what held it, read again now (decision
// 0320); a send that waited on its name, or on anything else, as a send (decision 0308); a launch
// as a launch; any other as a trade.
async function lapsedNoticeOf(parts: ExecutorParts, snapshot: IntentSnapshot, signal: AbortSignal) {
  const { record } = snapshot;
  const base = { agent: record.agentId, intent: record.id };
  const quote = bridgeQuoteOf(record);
  if (quote === undefined) {
    const values = { kind: lapsedKinds[record.kind] ?? "trade" };
    return { ...base, key: lapsedNoticeKey, values };
  }
  const held = await recheckBridge(snapshot, parts, signal);
  const values = { chain: quote.chainName, why: held.heldBy ?? "other" };
  return { ...base, key: "notice.bridgeLapsed", values };
}

// Ends a confirmed launch `create_lapsing` and tells the owner; answers whether it still waits.
async function endLapsing(
  parts: ExecutorParts,
  snapshot: IntentSnapshot,
  signal: AbortSignal,
): Promise<boolean> {
  const { cards } = snapshot.stored;
  const ended = await moveIntent({ parts, signal }, snapshot, { type: "launch_lapsing", cards });
  if (ended === undefined) {
    return true;
  }
  parts.log.warn("executor.launch_lapsing", { intentId: snapshot.record.id });
  parts.publish(launchLapsedNotice(ended.record));
  return false;
}

/** The owner's notice of a trade whose confirmation ran out while the fee was above the cap. */
const feeAboveCapNoticeKey = "notice.feeAboveCap";

/**
 * Gives a tapped intent whose confirmation ran out while the queue waited for the fee per gas to
 * fall to the network fee cap the next card version, for a new confirmation, and tells the owner
 * with `notice.feeAboveCap` (decision 0143); nothing is signed. A launch whose signed create call
 * lapses too soon for a new card ends `create_lapsing` instead, and the owner gets
 * `notice.launchStopped` (decision 0479). Any other intent is left to {@link expireIfLapsed}.
 * Answers whether it still waits for a queue.
 */
export async function reopenIfFeeLapsed(
  parts: ExecutorParts,
  intent: Id<"int">,
  signal: AbortSignal,
): Promise<boolean> {
  const snapshot = await parts.stored.snapshot(intent, { signal });
  const expiresAtMs = snapshot?.stored.confirmation?.expiresAtMs;
  if (
    snapshot?.record.state !== "confirmed" ||
    snapshot.stored.status.authorizedBy !== undefined ||
    expiresAtMs === undefined
  ) {
    return expireIfLapsed(parts, intent, signal);
  }
  if (parts.clock.now() < expiresAtMs) {
    return true;
  }
  const { cards } = snapshot.stored;
  // A launch whose signed create call lapses too soon for a new card ends instead (decision 0479).
  if (closesTooSoon(cards.closesByMs, parts.clock.now())) {
    return endLapsing(parts, snapshot, signal);
  }
  const reopened = await moveIntent({ parts, signal }, snapshot, {
    type: "fee_wait_lapsed",
    expiresAtMs,
    cards,
  });
  if (reopened === undefined) {
    return true;
  }
  const { agentId } = snapshot.record;
  parts.log.warn("executor.fee_wait_lapsed", { intentId: intent });
  parts.publish(noticePush({ key: feeAboveCapNoticeKey, agent: agentId, intent, values: {} }));
  return false;
}

/**
 * Moves each confirmed live intent whose confirmation or auto grant ran out while the engine was
 * stopped or locked to `expired`, and tells the owner with `notice.confirmationLapsed`; nothing is
 * signed (decision 0120). Answers the intents that still wait for a queue, in their order.
 */
export async function expireLapsed(
  parts: ExecutorParts,
  confirmed: readonly IntentRecord[],
  signal: AbortSignal,
): Promise<readonly IntentRecord[]> {
  const waits = await confirmed.reduce<Promise<readonly IntentRecord[]>>(
    async (earlier, record) => {
      const kept = await earlier;
      return (await expireIfLapsed(parts, record.id, signal)) ? [...kept, record] : kept;
    },
    Promise.resolve([]),
  );
  return waits;
}
