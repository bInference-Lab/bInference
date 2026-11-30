import type { StakeRefusal } from "@binference/chain/staking";
import type { AutoModeFacts } from "./auto-mode.js";
import type { CardRules } from "./card-rules.js";
import type {
  ConfigFailure,
  FillBreach,
  LaunchReadFailure,
  NameFailure,
  PinFailure,
  PolicyRejection,
  QuoteFailure,
  RiskReason,
  ServiceRefusalReason,
  SimulationFailure,
} from "./intent-reason.js";
import type { QuoteTerms } from "./intent-status.js";

/**
 * Every trigger that can move an intent (spec 6, section 3), named for what happened. A step that
 * owns a check reports its outcome; the state machine decides the next state.
 */
export const triggerTypes = [
  "policy_passed",
  "policy_refused",
  "quote_built",
  "quote_failed",
  "risk_passed",
  "risk_refused",
  "pin_reported",
  "pin_failed",
  "simulation_matched",
  "simulation_failed",
  "authorization_checked",
  "confirm_tapped",
  "confirm_requoted",
  "deny_tapped",
  "card_timer_fired",
  "authorization_lapsed",
  "fee_wait_lapsed",
  "cancel_requested",
  "paper_fill_recorded",
  "paper_holding_short",
  "launch_read_failed",
  "launch_lapsing",
  "name_refused",
  "name_moved",
  "stake_refused",
  "identity_refused",
  "queue_took",
  "steps_included",
  "step_reverted",
  "step_cancelled",
  "step_dropped",
  "fate_unknown",
  "finality_reached",
  "reorg_seen",
  "sent_step_found",
  "nonce_taken",
  "step_unsent",
  "fills_reconciled",
  "unfreeze_written",
  "order_written",
  "config_refused",
] as const;

/** The type of a trigger. */
export type TriggerType = (typeof triggerTypes)[number];

/**
 * Who or what withdrew an intent before signing: an `intent/cancel` call, a freeze or a stop, or
 * the executor once a step it took was never signed (decision 0109).
 */
export type CancelCause = "request" | "freeze" | "engine_stopping" | "step_unsent";

/**
 * At `simulated`: whether a fill's auto order or webhook rule still holds within its bounds, and
 * the first bound it breaks when it does not (spec 6, section 5).
 */
export interface FillCheck {
  readonly by: "fill";
  /** Absent: the fill holds. */
  readonly breach?: FillBreach;
  /** The fill's terms hash, stored with its authorization as it is confirmed (decision 0211). */
  readonly termsHash?: string;
}

/** At `simulated`: the facts the auto test reads, for an intent that is not a fill. */
export interface AutoModeCheck {
  readonly by: "auto_mode";
  readonly facts: AutoModeFacts;
}

/** What decides at `simulated` whether an intent skips its card. */
export type AuthorizationCheck = FillCheck | AutoModeCheck;

/** The owner's confirmation record of one card version. */
export interface ConfirmationRecord {
  readonly cardVersion: number;
  readonly expiresAtMs: number;
}

/** What the wallet queue reads as it takes a confirmed intent. */
export interface QueueFacts {
  /** The agent is live, not in paper mode. A rescue runs either way (decision 0100). */
  readonly isAgentLive: boolean;
  /** The policy still passes, checked again as the queue takes the intent. */
  readonly hasPolicyPassed: boolean;
  /** The confirmation record of an intent the owner tapped. */
  readonly confirmation?: ConfirmationRecord;
  /**
   * For an intent with `authorizedBy`: its auto order or webhook rule still holds, or the auto mode
   * keeps the version that authorized it.
   */
  readonly isAuthorizationValid?: boolean;
}

/** A trigger that carries nothing but its type. */
type NoFacts = object;

/** The facts each trigger carries, by trigger type. */
export interface TriggerFacts {
  readonly policy_passed: NoFacts;
  readonly policy_refused: { readonly reason: PolicyRejection };
  /** The venue quoted and built the steps, and their decode matches the request. */
  readonly quote_built: { readonly quote: QuoteTerms };
  readonly quote_failed: { readonly reason: QuoteFailure };
  /** The token is verified, or every risk source passed. */
  readonly risk_passed: NoFacts;
  readonly risk_refused: { readonly reason: RiskReason };
  /** A token launch's launchpad reported the pin of its words and picture. */
  readonly pin_reported: NoFacts;
  /**
   * A token launch's launchpad reported that its pin failed, or the pin wait ran out before it
   * reported one.
   */
  readonly pin_failed: { readonly reason: PinFailure };
  /** The net balance changes match the request, with no other outflow or approval. */
  readonly simulation_matched: NoFacts;
  readonly simulation_failed: { readonly reason: SimulationFailure };
  readonly authorization_checked: {
    readonly check: AuthorizationCheck;
    readonly cards: CardRules;
  };
  /** The owner tapped Confirm, or called `intent/confirm`, on a card version. */
  readonly confirm_tapped: { readonly cardVersion: number; readonly cards: CardRules };
  /** A tap on a stale quote, after the engine quoted and simulated again. */
  readonly confirm_requoted: {
    readonly cardVersion: number;
    readonly requote: QuoteTerms;
    readonly cards: CardRules;
  };
  /** The owner tapped Cancel, or called `intent/deny`. */
  readonly deny_tapped: NoFacts;
  readonly card_timer_fired: NoFacts;
  /**
   * Recovery found a confirmed intent's confirmation, or its auto grant, expired at
   * `expiresAtMs` before any queue took it (decision 0120).
   */
  readonly authorization_lapsed: { readonly expiresAtMs: number };
  /**
   * The owner's confirmation expired at `expiresAtMs` while the queue waited for the fee per gas
   * to fall to the network fee cap (decision 0143): the owner gets a new card version.
   */
  readonly fee_wait_lapsed: { readonly expiresAtMs: number; readonly cards: CardRules };
  readonly cancel_requested: {
    readonly cause: Exclude<CancelCause, "step_unsent">;
    readonly hasSignedStep: boolean;
  };
  /** Paper mode filled the intent at its confirmed quote. */
  readonly paper_fill_recorded: NoFacts;
  /**
   * Paper mode found, at the fill, that the paper portfolio holds less of a sale's or a swap's
   * input than its confirmed quote spends.
   */
  readonly paper_holding_short: NoFacts;
  /**
   * The wallet queue, taking a launch wallet's curve trade, could not read its launch's contracts:
   * the read failed, or the launchpad no longer holds the token on that curve (decision 0218).
   */
  readonly launch_read_failed: { readonly reason: LaunchReadFailure };
  /**
   * A token launch's signed create call lapses too soon for a card, or for a new one after a fee
   * wait: its card, by the intent's card rules, would close less than 30 seconds from now
   * (decision 0479). Nothing is signed.
   */
  readonly launch_lapsing: { readonly cards: CardRules };
  /** A send's `.bnb` name, resolved before anything was quoted, points to no person's address. */
  readonly name_refused: { readonly reason: NameFailure };
  /**
   * The wallet queue, taking a send by name, read its name again and found it pointing elsewhere
   * than its card, or nowhere: nothing is signed.
   */
  readonly name_moved: NoFacts;
  /**
   * The wallet queue, taking a staking move, planned it again and its venue refused it, such as a
   * validator jailed since the card (decision 0327), or `decode_mismatch` when the venue now plans
   * another move than the card confirmed: nothing is signed.
   */
  readonly stake_refused: { readonly reason: StakeRefusal | "decode_mismatch" };
  /**
   * The wallet queue, taking an identity registration, read the registry again and its wallet
   * holds an identity now, or the registry reports another version, or the call no longer decodes
   * as the card's (decision 0335): nothing is signed.
   */
  readonly identity_refused: {
    readonly reason: "identity_exists" | "registry_changed" | "decode_mismatch";
  };
  readonly queue_took: QueueFacts;
  /** Every step's receipt has status 1; for a rescue, every step has its last outcome. */
  readonly steps_included: NoFacts;
  /** A step's receipt has status 0. Later steps are not sent. */
  readonly step_reverted: NoFacts;
  /** A stuck step was replaced by a cancel at its nonce (spec 6, section 6). */
  readonly step_cancelled: NoFacts;
  /**
   * Every relay refused a stuck step's bytes for `droppedAfterBlocks` blocks, its nonce still
   * free, and it was recorded dropped (decision 0115).
   */
  readonly step_dropped: NoFacts;
  /** Startup found a sent step with no known fate. */
  readonly fate_unknown: NoFacts;
  /** The last step's block is final. */
  readonly finality_reached: NoFacts;
  /** A reorg removed a step's block before it was final. */
  readonly reorg_seen: NoFacts;
  /** Reconciliation found the step's transaction at its nonce after all. */
  readonly sent_step_found: NoFacts;
  /** Reconciliation found another transaction at the step's nonce. */
  readonly nonce_taken: NoFacts;
  /**
   * A step the executor took was never signed, and nothing will sign it (decision 0109).
   * `hasSignedStep`: an earlier step was signed, and a block holds it. `refusal`: a signer
   * service refused the step for this reason, which the intent stores (decision 0427).
   */
  readonly step_unsent: {
    readonly hasSignedStep: boolean;
    readonly refusal?: ServiceRefusalReason;
  };
  /**
   * Fills decoded and compared with the simulation. A bridge's comes only once a read found its
   * delivery or its refund (decision 0297).
   */
  readonly fills_reconciled: { readonly isDeliveryRead?: boolean };
  /** A confirmed unfreeze is written: its agents, and the install it names, are unfrozen. */
  readonly unfreeze_written: NoFacts;
  /** A confirmed auto order card is written: its order became active, or had ended. */
  readonly order_written: NoFacts;
  /**
   * A confirmed config change did not apply: a key its card named moved since, or the config no
   * longer takes it (decision 0393). Nothing was written.
   */
  readonly config_refused: {
    readonly reason: ConfigFailure;
  };
}

/** Something that happened to an intent, with the facts the state machine's guards read. */
export type IntentTrigger<K extends TriggerType = TriggerType> = {
  readonly [P in K]: { readonly type: P } & TriggerFacts[P];
}[K];
