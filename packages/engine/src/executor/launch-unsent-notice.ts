import type { Amount, TokenApproval } from "@binference/chain";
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

// The owner's notices of a launch ended on a step that was never signed (decision 0289), and of
// one whose create call failed on chain once a step before it landed (decisions 0479 and 0480).
const notSignedKey = "notice.launchNotSigned";
const stepUnsentKey = "notice.launchStepUnsent";
const failedPartWayKey = "notice.launchFailedPartWay";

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

/**
 * What the steps of a launch's plan before step `index` paid the launchpad in the chain's coin: a
 * lock that reserved the token's address (decision 0480), whose fee stays spent once it landed.
 * `undefined` for none, and for any intent but a token launch.
 */
export function paidLockOf(
  run: Pick<ExecutionRun, "plan">,
  ended: IntentRecord,
  index: number,
): Amount | undefined {
  const { family } = run.plan.chain;
  const paid = run.plan.steps
    .slice(0, index)
    .map((draft) => family.readDraft(draft))
    .reduce((sum, step) => sum + (step.ok ? step.value.nativeValue : 0n), 0n);
  const asset = ended.kind === "launchToken" ? launchQuoteOf(ended)?.fee.asset : undefined;
  return paid === 0n || asset === undefined ? undefined : { asset, base: paid };
}

/** What landed before a launch's create call: its lock's fee and the approval it left. */
interface PartWay {
  readonly lockFee?: Amount;
  readonly approval?: TokenApproval;
}

// What landed before step `index` of a launch that got past its first step: none for one that did
// not, as nothing reached the chain.
function partWayOf(run: Pick<ExecutionRun, "plan">, ended: IntentRecord, index: number): PartWay {
  if (ended.state === "cancelled") {
    return {};
  }
  const approval = standingApprovalOf(run, index);
  const lockFee = paidLockOf(run, ended, index);
  return {
    ...(lockFee === undefined ? {} : { lockFee }),
    ...(approval === undefined ? {} : { approval }),
  };
}

const isNothingLanded = (partWay: PartWay): boolean =>
  partWay.lockFee === undefined && partWay.approval === undefined;

// What a part-way notice says of what landed: the lock's fee, which stays spent, and the approval
// that stands, how much of which token and the launchpad's spender it lets spend it, shortened as
// a card shows an address, as every notice that names an approval shows its spender.
function landedOf(partWay: PartWay): Pick<Notice, "values" | "amounts"> {
  const { lockFee, approval } = partWay;
  const spender =
    approval === undefined ? {} : { spender: shortAddress(addressPartOf(approval.spender)) };
  return {
    values: {
      locked: lockFee === undefined ? "no" : "yes",
      approval: approval === undefined ? "no" : "yes",
      ...spender,
    },
    amounts: {
      ...(approval === undefined
        ? {}
        : { approved: { asset: approval.asset, base: approval.amountBase } }),
      ...(lockFee === undefined ? {} : { lockFee }),
    },
  };
}

/**
 * The owner's notice of a launch whose step `index` was never signed and never will be (decision
 * 0109): it was a launch, no token was made, why (its launchpad's signature ran out with its card,
 * decision 0479, or binference stopped), whether its picture and words may already be public,
 * and, once steps before it landed, the fee a lock of the token's address paid, which stays spent
 * with the network fee (decision 0480), and the exact approval that still stands, its spender and
 * how to end it. Recovery signs nothing, so the approval is told, not reset (decision 0289).
 */
export function launchUnsentNotice(
  run: Pick<ExecutionRun, "plan" | "parts">,
  ended: IntentRecord,
  index: number,
): EnginePush {
  const isLapsed = isPastCardClose(launchQuoteOf(ended)?.lapsesAtMs, run.parts.clock.now());
  const values = { ...launchValuesOf(ended), cause: isLapsed ? "lapsed" : "stopped" };
  const told = { agent: ended.agentId, intent: ended.id };
  const partWay = partWayOf(run, ended, index);
  if (isNothingLanded(partWay)) {
    return noticePush({ key: notSignedKey, ...told, values });
  }
  const landed = landedOf(partWay);
  return noticePush({
    key: stepUnsentKey,
    ...told,
    ...landed,
    values: { ...values, ...landed.values },
  });
}

/** How a launch's create call failed on chain: it reverted, a cancel took its place, or it dropped. */
export type LaunchFailure = "reverted" | "cancelled" | "dropped";

/**
 * The owner's notice of a launch whose create call, step `index`, failed on chain once a step
 * before it landed (decisions 0479 and 0480): no token was made, the fee a lock of the token's
 * address paid stays spent with the network fee, and an exact approval still stands, which the
 * launchpad's spender may spend until the owner's agent revokes it or a new launch sets it again.
 * `undefined` when nothing landed before it, which the step's own notice or receipt tells.
 */
export function launchFailedNotice(
  run: Pick<ExecutionRun, "plan">,
  ended: IntentRecord,
  failed: { readonly index: number; readonly how: LaunchFailure },
): EnginePush | undefined {
  const partWay = partWayOf(run, ended, failed.index);
  if (isNothingLanded(partWay)) {
    return undefined;
  }
  const landed = landedOf(partWay);
  const values = { ...launchValuesOf(ended), how: failed.how, ...landed.values };
  return noticePush({
    key: failedPartWayKey,
    agent: ended.agentId,
    intent: ended.id,
    ...landed,
    values,
  });
}

/**
 * The owner's notice of a confirmed launch that ended `create_lapsing` before anything signed: its
 * create call lapses too soon for a new card after a fee wait (decision 0479).
 */
export function launchLapsedNotice(ended: IntentRecord): EnginePush {
  const isPrivate = launchValuesOf(ended)["private"] === "yes";
  return noticePush(launchStoppedNotice(ended, { reason: "create_lapsing", isPrivate }));
}
