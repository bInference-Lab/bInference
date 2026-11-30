import type { TransactionRecord } from "../wallet-queue/transaction-record.js";

/**
 * Each step's transaction as recovery reads it: the last one stored for the step that a later
 * transaction did not replace and that was not dropped, by step.
 */
export function currentSteps(
  stored: readonly TransactionRecord[],
): ReadonlyMap<number, TransactionRecord> {
  const live = stored.filter(({ state }) => state !== "superseded" && state !== "dropped");
  return new Map(live.map((transaction) => [transaction.step, transaction]));
}
