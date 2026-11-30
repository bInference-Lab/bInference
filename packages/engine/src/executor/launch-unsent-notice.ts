import type { TokenApproval } from "@binference/chain";
import { addressPartOf, shortAddress } from "@binference/i18n";
import { requestDocument } from "../intents/intent-documents.schema.js";
import type { IntentRecord } from "../intents/intent-record.js";
import { tokenLaunchQuoteDocument } from "../intents/token-launch-quote.js";
import { launchStoppedNotice } from "../money-path/launch-ending.js";
import { isPastCardClose } from "../money-path/launch-lapse.js";
import type { EnginePush } from "../pushes/engine-push.js";
import { type Notice, noticePush } from "../pushes/notice-push.js";
import type { ExecutionRun } from "./executor-run.js";
import { launchQuoteOf } from "./launch-queue-check.js";
import { standingApprovalOf } from "./standing-approval.js";

// The owner's notices of a launch ended on a step that was never signed (decision 0289).
const notSignedKey = "notice.launchNotSigned";
const stepUnsentKey = "notice.launchStepUnsent";
// The owner's notice of a launch whose create call failed on chain after its approval landed.
const approvalLeftKey = "notice.launchApprovalLeft";

// What the notice says of the launch: its symbol, its launchpad, and whether its picture and
// words stayed private, as its stored quote holds no upload's pin.
function launchValuesOf(ended: IntentRecord): Readonly<Record<string, string>> {
  const request = requestDocument.decode(ended.request);
  const isLaunch = request.kind === "launchToken";
  const quote =
    ended.quote === undefined ? undefined : tokenLaunchQuoteDocument.decode(ended.quote);
  const isPrivate = quote !== undefined && quote.pin === undefined;
  return {
    symbol: isLaunch ? request.symbol : "",
    venue: isLaunch ? request.venue : "",
    private: isPrivate ? "yes" : "no",
  };
}

// What the notice says of an approval that stands: how much of which token, and the launchpad's
// spender it lets spend it, shortened as a card shows an address, as every notice that names an
// approval shows its spender.
function standingOf(approval: TokenApproval) {
  return {
    values: { spender: shortAddress(addressPartOf(approval.spender)) },
    amounts: { approved: { asset: approval.asset, base: approval.amountBase } },
  };
}

/**
 * The owner's notice of a launch whose step `index` was never signed and never will be (decision
 * 0109): it was a launch, no token was made, why (its launchpad's signature ran out with its card,
 * decision 0479, or binference stopped), whether its picture and words may already be public,
 * and, once its approval landed, the exact approval that still stands, its spender and how to end
 * it. Recovery signs nothing, so the approval is told, not reset (decision 0289).
 */
export function launchUnsentNotice(
  run: Pick<ExecutionRun, "plan" | "parts">,
  ended: IntentRecord,
  index: number,
): EnginePush {
  const approval = ended.state === "cancelled" ? undefined : standingApprovalOf(run, index);
  const quote = launchQuoteOf(ended);
  const isLapsed = isPastCardClose(quote?.lapsesAtMs, run.parts.clock.now());
  const values = { ...launchValuesOf(ended), cause: isLapsed ? "lapsed" : "stopped" };
  const told = { agent: ended.agentId, intent: ended.id, values };
  if (approval === undefined) {
    return noticePush({ key: notSignedKey, ...told });
  }
  const standing = standingOf(approval);
  const notice: Notice = {
    key: stepUnsentKey,
    ...told,
    values: { ...values, ...standing.values },
    amounts: standing.amounts,
  };
  return noticePush(notice);
}

/**
 * Tells the owner of the exact approval a token launch left standing when its create call, step
 * `index`, never landed after the approval did: it reverted or its cancel landed. The launchpad's
 * spender may spend it until the owner's agent revokes it or a new launch sets it again (decision
 * 0479). A launch with no approval before the failed step tells nothing here.
 */
export function tellLaunchApprovalLeft(
  run: Pick<ExecutionRun, "plan" | "parts">,
  ended: IntentRecord,
  failed: { readonly isCancel: boolean; readonly step: number },
): void {
  const approval = standingApprovalOf(run, failed.step);
  if (ended.kind !== "launchToken" || approval === undefined) {
    return;
  }
  const standing = standingOf(approval);
  const values = {
    ...launchValuesOf(ended),
    how: failed.isCancel ? "cancelled" : "reverted",
    ...standing.values,
  };
  const notice = { key: approvalLeftKey, agent: ended.agentId, intent: ended.id, values };
  run.parts.publish(noticePush({ ...notice, amounts: standing.amounts }));
}

/**
 * The owner's notice of a confirmed launch that ended `create_lapsing` before anything signed: its
 * create call lapses too soon for a new card after a fee wait (decision 0479).
 */
export function launchLapsedNotice(ended: IntentRecord): EnginePush {
  const isPrivate = launchValuesOf(ended)["private"] === "yes";
  return noticePush(launchStoppedNotice(ended, { reason: "create_lapsing", isPrivate }));
}
