import { noticeTableParts } from "./notice-table-parts.js";
import type { WrittenNotice } from "./write-notice.js";

const { coinAmount, padLaunch } = noticeTableParts;

// What landed before a launch's create call: a lock of its token's address and its approval.
const landed = { locked: "yes", approval: "yes", spender: "0x5c95…762b" };
const landedAmounts = { lockFee: coinAmount(10n), approved: coinAmount(6_000n) };

/**
 * One notice of each key of spec 4, section 4 that ends a token launch with no token, as the
 * engine publishes it: before its card, before its first step signed, part way before its create
 * call signed, and part way once its create call failed on chain (decisions 0289, 0479 and 0480).
 */
export const launchNoticeTable: Readonly<Record<string, WrittenNotice>> = {
  "notice.launchUnsent": { key: "notice.launchUnsent", values: { reason: "launch_moved" } },
  "notice.launchStopped": {
    key: "notice.launchStopped",
    values: { ...padLaunch, reason: "create_lapsing", private: "told" },
    parts: { why: { key: "reason.create_lapsing", values: {} } },
  },
  "notice.launchNotSigned": {
    key: "notice.launchNotSigned",
    values: { ...padLaunch, cause: "stopped" },
  },
  "notice.launchStepUnsent": {
    key: "notice.launchStepUnsent",
    values: { ...padLaunch, cause: "lapsed", ...landed },
    amounts: landedAmounts,
  },
  "notice.launchFailedPartWay": {
    key: "notice.launchFailedPartWay",
    values: { ...padLaunch, how: "reverted", ...landed },
    amounts: landedAmounts,
  },
};
