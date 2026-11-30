/**
 * Runs a suite's files one at a time, for a suite whose files share one chain, one engine or one
 * image. `fileParallelism: false` alone does not hold: Vitest takes `VITEST_MAX_WORKERS` over it,
 * and `heavy`, which caps a job's workers on a shared machine, sets it, so files ran at once
 * against what they share, a fork file re-pinning the fork under another's tests. This sets the
 * variable to one before Vitest reads it, and answers the options that say the same.
 */
export function oneFileAtATime(): { readonly fileParallelism: false; readonly maxWorkers: 1 } {
  process.env["VITEST_MAX_WORKERS"] = "1";
  return { fileParallelism: false, maxWorkers: 1 };
}
