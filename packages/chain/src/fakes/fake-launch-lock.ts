import { err, ok, type Result } from "@binference/core";
import { parseAssetRef } from "../caip/asset-ref.js";
import type { TxDraft } from "../transaction.js";
import type { DecodedLaunchLock } from "../venues/launch-terms.js";
import { fakeCallOf, isFakeUnsigned } from "./fake-draft.js";

/**
 * The data of a fake launchpad's step that reserves a token's address before its create call
 * (decision 0480), which {@link decodeFakeLaunchLock} reads back.
 */
export function fakeLockData(lock: DecodedLaunchLock): string {
  return ["lock", lock.token, lock.feeBase.toString()].join(",");
}

/**
 * Reads a fake launchpad's lock step from its draft, as {@link fakeLockData} wrote it: the token
 * it reserves and its fee. Any other draft is `unknown_call`.
 */
export function decodeFakeLaunchLock(draft: TxDraft): Result<DecodedLaunchLock, "unknown_call"> {
  const [kind, token = "", fee = "", ...rest] = fakeCallOf(draft)?.data.split(",") ?? [];
  const asset = parseAssetRef(token);
  return kind === "lock" && rest.length === 0 && asset.ok && isFakeUnsigned(fee)
    ? ok({ token: asset.value, feeBase: BigInt(fee) })
    : err("unknown_call");
}
