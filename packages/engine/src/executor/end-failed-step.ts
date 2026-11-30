import type { IntentSnapshot } from "../intents/create-stored-intents.js";
import { departSpentLock } from "./depart-spent-lock.js";
import { type ExecutionRun, moveIntent } from "./executor-run.js";
import { launchFailedNotice } from "./launch-unsent-notice.js";
import { tellStakeApprovalLeft } from "./stake-approval-left.js";

/**
 * Ends an intent whose step `step` will never land: its transaction reverted, or its cancel
 * landed. A liquid unstake whose approval landed before it tells the owner the approval stands
 * (decision 0331). A token launch whose lock of its token's address landed before it takes the
 * lock's fee out of the positions and names it on the move, so its receipt says it stays spent,
 * and the owner is told what landed before it (decision 0480).
 */
export async function endFailedStep(
  run: ExecutionRun,
  snapshot: IntentSnapshot,
  failed: { readonly isCancel: boolean; readonly step: number },
): Promise<void> {
  const trigger = { type: failed.isCancel ? "step_cancelled" : "step_reverted" } as const;
  const isLaunch = snapshot.record.kind === "launchToken";
  const lockFee = isLaunch ? await departSpentLock(run, snapshot, failed.step) : undefined;
  const move = lockFee === undefined ? trigger : { trigger, named: { lockFee } };
  const ended = await moveIntent(run, snapshot, move);
  if (ended === undefined) {
    return;
  }
  tellStakeApprovalLeft(run, ended.record, failed.step);
  const how = failed.isCancel ? "cancelled" : "reverted";
  const told = isLaunch
    ? launchFailedNotice(run, ended.record, { index: failed.step, how })
    : undefined;
  if (told !== undefined) {
    run.parts.publish(told);
  }
}
