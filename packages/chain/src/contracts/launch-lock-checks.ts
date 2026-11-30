import assert from "node:assert/strict";
import type { LaunchOptionValue } from "../venues/launch-option.js";
import type { DecodedLaunch, DecodedLaunchLock, LaunchBuild } from "../venues/launch-terms.js";
import type { Launcher } from "../venues/ports.js";

// The one step before the create call that reserves the token's address, if any, as the launcher's
// lock decoder reads it: it reserves the build's token.
function lockOf(launcher: Launcher, build: LaunchBuild): DecodedLaunchLock | undefined {
  const locks = build.steps.slice(0, -1).flatMap((step) => {
    const lock = launcher.decodeLaunchLock?.(step);
    return lock?.ok === true ? [lock.value] : [];
  });
  assert.ok(locks.length <= 1);
  const [lock] = locks;
  assert.ok(lock === undefined || lock.token === build.token);
  return lock;
}

/**
 * What a launch's plan pays and writes, for the launcher contract: a lock pays the whole fee, the
 * create call then none of it, and the lock setting is on exactly when a lock comes first, which no
 * create call names (decision 0480); a launcher that builds no lock writes no such setting.
 */
export function paidAndWritten(
  launcher: Launcher,
  build: LaunchBuild,
  created: DecodedLaunch,
): { readonly feeBase: bigint; readonly options: Readonly<Record<string, LaunchOptionValue>> } {
  const lock = lockOf(launcher, build);
  const name = launcher.lockSetting;
  assert.ok(lock === undefined || created.feeBase === 0n);
  assert.ok(name !== undefined || lock === undefined);
  assert.ok(name === undefined || !Object.hasOwn(created.options, name));
  const written = name === undefined ? {} : { [name]: lock !== undefined };
  return { feeBase: lock?.feeBase ?? created.feeBase, options: { ...created.options, ...written } };
}
