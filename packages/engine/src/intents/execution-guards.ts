import { err, ok, type Result } from "@binference/core";
import { closesTooSoon } from "./card-rules.js";
import { isCardOnlyKind } from "./intent-kind.js";
import type { IntentStatus } from "./intent-status.js";
import type { QueueFacts } from "./intent-trigger.js";
import type {
  GuardInput,
  IntentChange,
  TransitionGuard,
  TransitionProblem,
} from "./transition-guard.js";

/**
 * Any state before `executing` to `cancelled`: nothing is signed yet. A freeze spares a rescue,
 * which works while frozen.
 */
export function cancelIntent({
  status,
  trigger,
}: GuardInput<"cancel_requested">): Result<IntentChange, TransitionProblem> {
  if (trigger.hasSignedStep) {
    return err("already_signed");
  }
  if (trigger.cause === "freeze" && status.kind === "rescue") {
    return err("rescue_outlasts_freeze");
  }
  return ok({ cancelCause: trigger.cause });
}

/** `confirmed` to `paper_filled`: a paper intent fills at its confirmed quote. */
export function fillOnPaper({
  status,
}: GuardInput<"paper_fill_recorded">): Result<IntentChange, TransitionProblem> {
  if (isCardOnlyKind(status.kind)) {
    return err("no_steps");
  }
  return status.isPaper ? ok({}) : err("live_intent");
}

/**
 * `confirmed` to `failed_check` with `nothing_to_sell`: the paper portfolio holds less of a paper
 * intent's input than its confirmed quote spends, so it never fills.
 */
export function shortOnPaper({
  status,
}: GuardInput<"paper_holding_short">): Result<IntentChange, TransitionProblem> {
  if (isCardOnlyKind(status.kind)) {
    return err("no_steps");
  }
  return status.isPaper ? ok({ reason: "nothing_to_sell" }) : err("live_intent");
}

/**
 * `confirmed` to `failed_check` when the wallet queue could not read a live curve trade's launch
 * as it took it (decision 0218): nothing was signed, and the reason is stored.
 */
export function failLaunchRead({
  status,
  trigger,
}: GuardInput<"launch_read_failed">): Result<IntentChange, TransitionProblem> {
  return status.isPaper ? err("paper_intent") : ok({ reason: trigger.reason });
}

/**
 * `assessed`, `simulated` or `confirmed` to `failed_check` with `create_lapsing`: a token launch
 * whose card, by its card rules, would close less than 30 seconds from now, before its first card
 * or in the place of a new one after a fee wait (decision 0479); nothing is signed.
 */
export function lapseLaunch({
  status,
  trigger,
  nowMs,
}: GuardInput<"launch_lapsing">): Result<IntentChange, TransitionProblem> {
  if (status.kind !== "launchToken") {
    return err("not_launch");
  }
  return closesTooSoon(trigger.cards.closesByMs, nowMs)
    ? ok({ reason: "create_lapsing" })
    : err("not_lapsing");
}

/**
 * `confirmed` to `failed_check` with `name_moved`: the wallet queue read a live send's name again
 * and found it pointing elsewhere than its card (spec 6, section 5); nothing was signed.
 */
export function failMovedName({
  status,
}: GuardInput<"name_moved">): Result<IntentChange, TransitionProblem> {
  if (status.kind !== "send") {
    return err("not_send");
  }
  return status.isPaper ? err("paper_intent") : ok({ reason: "name_moved" });
}

/**
 * `confirmed` to `failed_check` with the venue's reason: the wallet queue planned a live staking
 * move again as it took it and the venue refused it (decision 0327); nothing was signed.
 */
export function failStakeAtQueue({
  status,
  trigger,
}: GuardInput<"stake_refused">): Result<IntentChange, TransitionProblem> {
  if (status.kind !== "stake") {
    return err("not_stake");
  }
  return status.isPaper ? err("paper_intent") : ok({ reason: trigger.reason });
}

/**
 * `confirmed` to `failed_check` with the registry's reason: the wallet queue read a live identity
 * registration's registry again as it took it and found it refused (decision 0335); nothing was
 * signed.
 */
export function failIdentityAtQueue({
  status,
  trigger,
}: GuardInput<"identity_refused">): Result<IntentChange, TransitionProblem> {
  if (status.kind !== "registerIdentity") {
    return err("not_identity");
  }
  return status.isPaper ? err("paper_intent") : ok({ reason: trigger.reason });
}

// A tapped intent needs the confirmation of its current card version, unexpired; a fill or an
// auto-mode intent needs its authorization to still hold.
function approvalProblem(
  status: IntentStatus,
  facts: QueueFacts,
  nowMs: number,
): TransitionProblem | undefined {
  if (status.authorizedBy !== undefined) {
    return facts.isAuthorizationValid === true ? undefined : "authorization_lapsed";
  }
  const { confirmation } = facts;
  if (confirmation === undefined || confirmation.cardVersion !== status.card?.version) {
    return "no_confirmation";
  }
  return nowMs < confirmation.expiresAtMs ? undefined : "expired";
}

/**
 * `confirmed` to `executing`: the wallet queue takes a live intent whose confirmation record exists
 * and is unexpired, or whose authorization holds, and whose policy still passes. The agent must be
 * live, except for a rescue, which moves the real funds in paper mode too (decision 0100). An
 * unfreeze has no step for a queue to take (decision 0128).
 */
export function takeIntoQueue({
  status,
  trigger,
  nowMs,
}: GuardInput<"queue_took">): Result<IntentChange, TransitionProblem> {
  if (status.isPaper) {
    return err("paper_intent");
  }
  if (status.kind === "unfreeze" || isCardOnlyKind(status.kind)) {
    return err("no_steps");
  }
  if (!trigger.isAgentLive && status.kind !== "rescue") {
    return err("agent_not_live");
  }
  if (!trigger.hasPolicyPassed) {
    return err("policy_refused");
  }
  const problem = approvalProblem(status, trigger, nowMs);
  return problem === undefined ? ok({}) : err(problem);
}

/**
 * `executing` to `failed_onchain` when a step reverts, or a stuck step is cancelled or dropped. A rescue
 * retries a failed step instead and settles with every step's outcome (spec 6, section 5).
 */
export function failOnchain(
  reason: "reverted" | "stuck_cancelled" | "stuck_dropped",
): TransitionGuard<"step_reverted" | "step_cancelled" | "step_dropped"> {
  return ({ status }) => (status.kind === "rescue" ? err("rescue_retries") : ok({ reason }));
}

/**
 * `finalized` to `reconciled`. A bridge reconciles only once a read of its destination chain found
 * its delivery, or a read of its source chain its refund (decision 0297): no timer ends it.
 */
export function reconcileFills({
  status,
  trigger,
}: GuardInput<"fills_reconciled">): Result<IntentChange, TransitionProblem> {
  return status.kind === "bridge" && trigger.isDeliveryRead !== true
    ? err("delivery_pending")
    : ok({});
}

/**
 * `executing` to `cancelled` once a step the executor took was never signed, and no step was
 * before it (decision 0109): nothing reached the chain. A signer service's refusal is stored as
 * the reason (decision 0427).
 */
export function cancelUnsent({
  trigger,
}: GuardInput<"step_unsent">): Result<IntentChange, TransitionProblem> {
  if (trigger.hasSignedStep) {
    return err("already_signed");
  }
  const { refusal } = trigger;
  return ok({ cancelCause: "step_unsent", ...(refusal === undefined ? {} : { reason: refusal }) });
}

/**
 * `executing` to `failed_onchain` with `step_unsent` once a step was never signed after an
 * earlier one landed (decision 0109), or with the signer service's refusal in its place (decision
 * 0427). A rescue retries a failed step instead (spec 6, section 5).
 */
export function failUnsent({
  status,
  trigger,
}: GuardInput<"step_unsent">): Result<IntentChange, TransitionProblem> {
  if (!trigger.hasSignedStep) {
    return err("nothing_signed");
  }
  const reason = trigger.refusal ?? "step_unsent";
  return status.kind === "rescue" ? err("rescue_retries") : ok({ reason });
}

/**
 * `confirmed` to `reconciled` once an unfreeze is written (decision 0128): it has no step, so its
 * write is its whole run. Any other kind runs through the paper fill or the wallet queue.
 */
export function writeUnfreeze({
  status,
}: GuardInput<"unfreeze_written">): Result<IntentChange, TransitionProblem> {
  return status.kind === "unfreeze" ? ok({}) : err("not_unfreeze");
}

/**
 * `confirmed` to `failed_check` when a confirmed config change does not apply: a key its card
 * named moved since, or the config no longer takes it (decision 0393). Nothing was written.
 */
export function refuseConfig({
  status,
  trigger,
}: GuardInput<"config_refused">): Result<IntentChange, TransitionProblem> {
  return status.kind === "configChange" ? ok({ reason: trigger.reason }) : err("not_config_change");
}

/**
 * `confirmed` to `reconciled` once an auto order's or a webhook rule's card is written (decisions
 * 0189 and 0299): its order or rule became active on the tap, or had ended before it. It has no
 * step, in paper mode or live.
 */
export function writeOrder({
  status,
}: GuardInput<"order_written">): Result<IntentChange, TransitionProblem> {
  return isCardOnlyKind(status.kind) ? ok({}) : err("not_auto_order");
}
