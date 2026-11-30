import type { Amount } from "@binference/chain";
import type { IntentSnapshot } from "../intents/create-stored-intents.js";
import type { DepartureDraft } from "../positions/departure-record.js";
import type { ExecutionRun } from "./executor-run.js";
import { paidLockOf } from "./launch-unsent-notice.js";
import { paidSteps } from "./reconcile-departures.js";

/**
 * Takes what a token launch's lock of its token's address paid out of the coin's position, its fee
 * and its network fee, as a departure (decision 0127), when the launch ends with no token once
 * that lock landed (decision 0480): steps before `index` that ran and paid the launchpad. Answers
 * the fee, which the launch's end names, or `undefined` when no lock paid one. A store that
 * refuses it is logged: the launch ends all the same, and the positions, which only show it, keep
 * the coin.
 */
export async function departSpentLock(
  run: ExecutionRun,
  snapshot: IntentSnapshot,
  index: number,
): Promise<Amount | undefined> {
  const lockFee = paidLockOf(run, snapshot.record, index);
  if (lockFee === undefined) {
    return undefined;
  }
  const { family } = run.plan.chain;
  const atMs = run.parts.clock.now();
  const ran = await paidSteps(run, snapshot);
  const departures = ran.flatMap((landed): DepartureDraft[] => {
    const draft = run.plan.steps[landed.step];
    const read = draft === undefined ? undefined : family.readDraft(draft);
    const value = read?.ok === true ? read.value.nativeValue : 0n;
    return landed.step >= index || !landed.succeeded || value === 0n
      ? []
      : [
          {
            walletId: snapshot.record.walletId,
            atMs,
            txHash: landed.txHash,
            sent: { asset: lockFee.asset, base: value },
            gas: landed.gas,
          },
        ];
  });
  const intentId = snapshot.record.id;
  const departed =
    departures.length === 0 ||
    (await run.parts.valuedPositions.depart({ intentId, departures }, { signal: run.signal })).ok;
  if (!departed) {
    run.parts.log.warn("executor.lock_fee_unbooked", { intentId });
  }
  return lockFee;
}
