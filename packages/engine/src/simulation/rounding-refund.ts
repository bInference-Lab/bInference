import { bpsPerWhole } from "@binference/core";

/**
 * Whether a trade call that may pay back what its contract rounds off the input (decision 0476)
 * spends what it may of `inputBase`: at most the input, and at least the input less 1 basis point
 * of it, rounded down so the shortfall never passes the bound. A venue that does not declare
 * `refundsRounding` spends exactly its input, and never reaches this check.
 */
export function spendsWithinRoundingRefund(spentBase: bigint, inputBase: bigint): boolean {
  const refundBase = inputBase / BigInt(bpsPerWhole);
  return spentBase <= inputBase && spentBase >= inputBase - refundBase;
}
