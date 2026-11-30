import { err, ok, type Result } from "@binference/core";
import { authorizeIntent, breakFill, openCard } from "./authorization-guards.js";
import {
  confirmRequote,
  confirmTap,
  expireCard,
  lapseAuthorization,
  reopenAfterFeeWait,
  reopenCard,
} from "./confirmation-guards.js";
import {
  cancelIntent,
  cancelUnsent,
  failLaunchRead,
  lapseLaunch,
  failMovedName,
  failIdentityAtQueue,
  failStakeAtQueue,
  failOnchain,
  failUnsent,
  fillOnPaper,
  shortOnPaper,
  reconcileFills,
  takeIntoQueue,
  refuseConfig,
  writeOrder,
  writeUnfreeze,
} from "./execution-guards.js";
import type { IntentState } from "./intent-state.js";
import { type TriggerType, triggerTypes } from "./intent-trigger.js";
import type {
  GuardInput,
  IntentChange,
  TransitionGuard,
  TransitionProblem,
} from "./transition-guard.js";

/** One row of the transition table: from these states, on its trigger, to one state. */
export interface TransitionRow<K extends TriggerType> {
  readonly from: readonly IntentState[];
  readonly to: IntentState;
  readonly guard: TransitionGuard<K>;
}

/** The transition table: the rows each trigger can take, in the order they are tried. */
export type TransitionTable = { readonly [K in TriggerType]: readonly TransitionRow<K>[] };

/** One transition the table allows, without its guard. */
export interface TransitionRule {
  readonly from: IntentState;
  readonly trigger: TriggerType;
  readonly to: IntentState;
}

/**
 * The states a proposal passes on its way to its card, or to its confirmation without one: nothing
 * of it is signed and no card of it is shown (spec 6).
 */
export const statesBeforeCard: readonly IntentState[] = [
  "proposed",
  "checked",
  "quoted",
  "assessed",
  "simulated",
];

/** The states an intent leaves through `cancelled` while nothing of it is signed (spec 6). */
export const statesBeforeSigning: readonly IntentState[] = [
  ...statesBeforeCard,
  "awaiting_confirmation",
  "confirmed",
];

function pass(): Result<IntentChange, TransitionProblem> {
  return ok({});
}

function storeReason({
  trigger,
}: GuardInput<
  "policy_refused" | "quote_failed" | "risk_refused" | "pin_failed" | "simulation_failed"
>): Result<IntentChange, TransitionProblem> {
  return ok({ reason: trigger.reason });
}

// A token launch leaves `quoted` for `assessed` only on its launchpad's pin report (decision
// 0234): it has no token to weigh yet, and its card must never open before the pin.
function passRisk({ status }: GuardInput<"risk_passed">): Result<IntentChange, TransitionProblem> {
  return status.kind === "launchToken" ? err("pin_missing") : ok({});
}

function reportPin({
  status,
}: GuardInput<"pin_reported">): Result<IntentChange, TransitionProblem> {
  return status.kind === "launchToken" ? ok({}) : err("not_launch");
}

function failPin(input: GuardInput<"pin_failed">): Result<IntentChange, TransitionProblem> {
  return input.status.kind === "launchToken" ? storeReason(input) : err("not_launch");
}

// Only a send names a `.bnb` name, which its resolve step reads before anything is quoted.
function refuseName({
  status,
  trigger,
}: GuardInput<"name_refused">): Result<IntentChange, TransitionProblem> {
  return status.kind === "send" ? ok({ reason: trigger.reason }) : err("not_send");
}

/**
 * The intent state machine's transition table (spec 6, section 3). Rows beyond the spec's table
 * come from its text: a reorg moves `included` back to `executing` (section 3), and reconciliation
 * ends `unknown_after_send` in `executing` or `failed_onchain` (section 7). A token launch waits in
 * `quoted` for its pin, which alone moves it on (decision 0234).
 */
export const transitionTable: TransitionTable = {
  policy_passed: [{ from: ["proposed"], to: "checked", guard: pass }],
  policy_refused: [{ from: ["proposed"], to: "rejected_policy", guard: storeReason }],
  name_refused: [{ from: ["proposed"], to: "failed_check", guard: refuseName }],
  quote_built: [
    { from: ["checked"], to: "quoted", guard: ({ trigger }) => ok({ quote: trigger.quote }) },
  ],
  quote_failed: [{ from: ["checked"], to: "failed_check", guard: storeReason }],
  risk_passed: [{ from: ["quoted"], to: "assessed", guard: passRisk }],
  risk_refused: [{ from: ["quoted"], to: "risk_blocked", guard: storeReason }],
  pin_reported: [{ from: ["quoted"], to: "assessed", guard: reportPin }],
  pin_failed: [{ from: ["quoted"], to: "failed_check", guard: failPin }],
  simulation_matched: [{ from: ["assessed"], to: "simulated", guard: pass }],
  simulation_failed: [{ from: ["quoted", "assessed"], to: "failed_check", guard: storeReason }],
  authorization_checked: [
    { from: ["simulated"], to: "confirmed", guard: authorizeIntent },
    { from: ["simulated"], to: "failed_check", guard: breakFill },
    { from: ["simulated"], to: "awaiting_confirmation", guard: openCard },
  ],
  confirm_tapped: [{ from: ["awaiting_confirmation"], to: "confirmed", guard: confirmTap }],
  confirm_requoted: [
    { from: ["awaiting_confirmation"], to: "confirmed", guard: confirmRequote },
    { from: ["awaiting_confirmation"], to: "awaiting_confirmation", guard: reopenCard },
  ],
  deny_tapped: [{ from: ["awaiting_confirmation"], to: "denied", guard: pass }],
  card_timer_fired: [{ from: ["awaiting_confirmation"], to: "expired", guard: expireCard }],
  authorization_lapsed: [{ from: ["confirmed"], to: "expired", guard: lapseAuthorization }],
  fee_wait_lapsed: [
    { from: ["confirmed"], to: "awaiting_confirmation", guard: reopenAfterFeeWait },
  ],
  cancel_requested: [{ from: statesBeforeSigning, to: "cancelled", guard: cancelIntent }],
  paper_fill_recorded: [{ from: ["confirmed"], to: "paper_filled", guard: fillOnPaper }],
  paper_holding_short: [{ from: ["confirmed"], to: "failed_check", guard: shortOnPaper }],
  launch_read_failed: [{ from: ["confirmed"], to: "failed_check", guard: failLaunchRead }],
  launch_lapsing: [
    { from: ["assessed", "simulated", "confirmed"], to: "failed_check", guard: lapseLaunch },
  ],
  name_moved: [{ from: ["confirmed"], to: "failed_check", guard: failMovedName }],
  stake_refused: [{ from: ["confirmed"], to: "failed_check", guard: failStakeAtQueue }],
  identity_refused: [{ from: ["confirmed"], to: "failed_check", guard: failIdentityAtQueue }],
  queue_took: [{ from: ["confirmed"], to: "executing", guard: takeIntoQueue }],
  steps_included: [{ from: ["executing"], to: "included", guard: pass }],
  step_reverted: [{ from: ["executing"], to: "failed_onchain", guard: failOnchain("reverted") }],
  step_cancelled: [
    { from: ["executing"], to: "failed_onchain", guard: failOnchain("stuck_cancelled") },
  ],
  step_dropped: [
    { from: ["executing"], to: "failed_onchain", guard: failOnchain("stuck_dropped") },
  ],
  fate_unknown: [{ from: ["executing"], to: "unknown_after_send", guard: pass }],
  finality_reached: [{ from: ["included"], to: "finalized", guard: pass }],
  reorg_seen: [{ from: ["included"], to: "executing", guard: pass }],
  sent_step_found: [{ from: ["unknown_after_send"], to: "executing", guard: pass }],
  nonce_taken: [
    {
      from: ["unknown_after_send"],
      to: "failed_onchain",
      guard: () => ok({ reason: "nonce_taken" }),
    },
  ],
  step_unsent: [
    { from: ["executing"], to: "cancelled", guard: cancelUnsent },
    { from: ["executing"], to: "failed_onchain", guard: failUnsent },
  ],
  fills_reconciled: [{ from: ["finalized"], to: "reconciled", guard: reconcileFills }],
  unfreeze_written: [{ from: ["confirmed"], to: "reconciled", guard: writeUnfreeze }],
  order_written: [{ from: ["confirmed"], to: "reconciled", guard: writeOrder }],
  config_refused: [{ from: ["confirmed"], to: "failed_check", guard: refuseConfig }],
};

function rulesOf(trigger: TriggerType): readonly TransitionRule[] {
  const rows: readonly Pick<TransitionRow<TriggerType>, "from" | "to">[] = transitionTable[trigger];
  return rows.flatMap((row) => row.from.map((from) => ({ from, trigger, to: row.to })));
}

/** Every transition the table allows, one rule per source state, without the guards. */
export function listTransitions(): readonly TransitionRule[] {
  return triggerTypes.flatMap((trigger) => rulesOf(trigger));
}
