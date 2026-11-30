import type { IntentSnapshot } from "../intents/create-stored-intents.js";
import { noticePush } from "../pushes/notice-push.js";
import type { TransactionRecord } from "../wallet-queue/transaction-record.js";
import { departSpentLock } from "./depart-spent-lock.js";
import { type ExecutionRun, moveIntent } from "./executor-run.js";
import { launchFailedNotice } from "./launch-unsent-notice.js";
import type { DroppedStep } from "./watch-dropped.js";

// The owner's notices of an intent whose stuck step was dropped (decision 0115).
const droppedNoticeKey = "notice.stepDropped";
const droppedPartWayNoticeKey = "notice.stepDroppedPartWay";

/**
 * Ends an `executing` intent whose stuck step was dropped (decision 0115): `failed_onchain` with
 * `stuck_dropped`, and the owner's notice, which says whether a step before it landed: for a token
 * launch, what landed before it, the fee of a lock of its token's address taken out of the
 * positions and named on the move (decision 0480). `dropped` is the step's transaction, recorded
 * `dropped` already, so the wallet's nonce is free again.
 * Answers the step for `watchDropped` to watch once the wallet's queue is free.
 */
export async function endDropped(
  run: ExecutionRun,
  snapshot: IntentSnapshot,
  dropped: TransactionRecord,
): Promise<DroppedStep | undefined> {
  const isLaunch = snapshot.record.kind === "launchToken";
  const lockFee = isLaunch ? await departSpentLock(run, snapshot, dropped.step) : undefined;
  const trigger = { type: "step_dropped" } as const;
  const ended = await moveIntent(
    run,
    snapshot,
    lockFee === undefined ? trigger : { trigger, named: { lockFee } },
  );
  if (ended === undefined) {
    return undefined;
  }
  const { id, agentId } = ended.record;
  run.parts.log.warn("executor.step_dropped", { intentId: id, chain: run.plan.chain.ref });
  const launch = isLaunch
    ? launchFailedNotice(run, ended.record, { index: dropped.step, how: "dropped" })
    : undefined;
  const key = dropped.step > 0 ? droppedPartWayNoticeKey : droppedNoticeKey;
  run.parts.publish(launch ?? noticePush({ key, agent: agentId, intent: id, values: {} }));
  return { intent: ended.record, dropped };
}
