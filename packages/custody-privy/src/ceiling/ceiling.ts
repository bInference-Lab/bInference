import type { ChainRef } from "@binference/chain";
import type { EvmChain } from "@binference/chain-evm";
import type { AbiFunction, PolicyRule } from "./policy-rule.js";

/** One function a wallet may call on one contract (decision 0149). */
export interface CeilingCall {
  /** The contract, an EVM address in any case. */
  readonly contract: string;
  /** The function, as the JSON ABI entry Privy decodes the calldata with. */
  readonly abi: AbiFunction;
  /** The function's address inputs that must be the signing wallet itself, such as a receiver. */
  readonly walletInputs: readonly string[];
  /**
   * The most native coin, in base units, the call may send, in place of the chain's cap per call,
   * as its venue declares (decision 0325); absent, the chain's cap.
   */
  readonly maxValueBase?: bigint;
}

/**
 * One function a launch wallet may call on any contract (decision 0217): a call a launchpad
 * declares on the contracts each launch makes, which no list of addresses can hold. Its pinned
 * inputs must be the signing wallet itself, and it pins one at least.
 */
export type LaunchCall = Omit<CeilingCall, "contract" | "maxValueBase">;

/**
 * A launchpad's sign-in a launch wallet's ceiling allows (decision 0477): a `personal_sign` of a
 * message that starts with the prefix and takes at most `mostBytes` bytes.
 */
export interface CeilingSignIn {
  /** The launchpad, by its venue id, which names its rule. */
  readonly venue: string;
  readonly prefix: string;
  /** The most bytes the message takes: its prefix's and the most its nonce holds. */
  readonly mostBytes: bigint;
}

/**
 * What a launch wallet's ceiling allows on one chain beyond an agent wallet's (decision 0217): the
 * launch calls, each on any contract, and, when a launchpad names a launch contract as a spender,
 * an `approve` naming any spender. Every launch rule holds the chain's 24-hour caps. A launchpad
 * whose API needs the wallet to log in adds its sign-in (decision 0477), which moves nothing.
 */
export interface LaunchCeiling {
  readonly calls: readonly LaunchCall[];
  readonly approvesAnySpender: boolean;
  /** The sign-ins of the chain's launchpads whose API needs one; none when absent. */
  readonly signIns?: readonly CeilingSignIn[];
}

/** One rolling 24-hour cap: the Privy aggregation that sums it, and the most the sum may reach. */
export interface DayCap {
  /** The aggregation's id on Privy. */
  readonly aggregation: string;
  /** The most the sum may reach, in base units, the request being signed included. */
  readonly limitBase: bigint;
  /**
   * For an approval cap, the token whose approvals it sums. A cap read back from a policy names
   * none, as its rules hold only the aggregation; a bridge route needs its token named here.
   */
  readonly token?: string;
}

/** The most aggregations Privy keeps for one app ("Stateful policies", docs.privy.io). */
export const maxAggregations = 10;

/** The rolling 24-hour caps of one chain, each summed by Privy for every wallet of the app. */
export interface ChainCaps {
  /** The native coin the wallets send: a contract call stops once it would pass this. */
  readonly native: DayCap;
  /** One per capped token, on the amounts its `approve` calls name: approvals stop past it. */
  readonly approvals: readonly DayCap[];
}

/** What the ceiling allows on one chain (spec 5, section 4). */
export interface CeilingChain {
  readonly chain: EvmChain;
  /** The functions the agent's enabled venues call on this chain: the only calls allowed. */
  readonly calls: readonly CeilingCall[];
  /** The venues' declared spenders on this chain: the only accounts an `approve` may name. */
  readonly spenders: readonly string[];
  /**
   * The most native coin, in base units, that one contract call may send: 1 BNB by default
   * (decision 0094). Sends to the rescue address and saved addresses carry no cap.
   */
  readonly perTxNativeCapBase: bigint;
  readonly caps: ChainCaps;
  /** What a launch wallet's ceiling adds on the chain; absent on every agent wallet's. */
  readonly launch?: LaunchCeiling;
  /** The bridge deposits a call may make from the chain, one per destination; none if absent. */
  readonly bridges?: readonly BridgeDeposit[];
}

/**
 * The inputs of a bridge deposit a ceiling binds (decision 0302), each a top-level input of the
 * function: the recipient, an `address` that takes 20 bytes or a `bytes32` that takes 32 (decision
 * 0313), the destination chain's id, the token that leaves and the token that arrives, an
 * `address` or, on a destination of another family, a `bytes32`. An input that must be empty, such
 * as a message, is the signer's alone to check: Privy takes no condition for an empty `bytes`
 * value (seen on its test app, 2026-10-31).
 */
export interface BridgeInputs {
  readonly recipient: string;
  readonly destinationChain: string;
  readonly tokenIn: string;
  readonly tokenOut: string;
}

/** A function that deposits into a bridge on one contract, and the inputs a ceiling binds. */
export interface BridgeCall extends CeilingCall {
  readonly bridge: BridgeInputs;
}

/** One route of a bridge: the token that leaves and the token that arrives, as a pair. */
export interface BridgeRoute {
  readonly tokenIn: string;
  readonly tokenOut: string;
}

/**
 * A bridge deposit a venue's routes reach one destination chain with (decision 0302): the deposit
 * function and the routes the bridge serves there, each a pair of tokens. Who it may pay comes
 * from the ceiling's addresses, never from the venue.
 */
export interface BridgeDeposit {
  readonly call: BridgeCall;
  /** The destination chain's EIP-155 id as decimal text. */
  readonly destinationChainId: string;
  readonly routes: readonly BridgeRoute[];
}

/**
 * A bridge deposit with the addresses it may pay on its destination: those saved for that chain,
 * as recipient bytes in lowercase hex or as EVM addresses in any case, of the length its recipient
 * input takes.
 */
export interface BridgeTarget extends BridgeDeposit {
  readonly recipients: readonly string[];
}

/**
 * The addresses the owner key lets a wallet pay on one chain (decision 0313): by a send on a chain
 * the ceiling enables, by a bridge deposit on a destination (decision 0302). An address saved for
 * one chain is listed for that chain alone, so a send on another chain never pays it.
 */
export interface ChainAddresses {
  /**
   * The chain's id as decimal text, as the rules bind it: its EIP-155 id, or the id a bridge gives
   * a destination of another family.
   */
  readonly chainId: string;
  /** Each address as recipient bytes in lowercase hex, or as an EVM address in any case. */
  readonly addresses: readonly string[];
}

/** A chain's ceiling before its 24-hour caps are attached, as the registry gives it. */
export type CeilingChainPlan = Omit<CeilingChain, "caps">;

/** Everything a wallet's ceiling is built from. */
export interface CeilingRequest {
  /** The chains the owner enabled, chain 56 first. */
  readonly chains: readonly CeilingChain[];
  /** The owner's rescue address, an EVM address, which a send on every enabled chain may pay. */
  readonly rescue: string;
  /**
   * Per chain, the addresses the owner saved for it with the owner key (decisions 0091 and 0313):
   * a send on an enabled chain pays those of that chain, a bridge those of its destination.
   */
  readonly saved: readonly ChainAddresses[];
  /**
   * Per destination chain, the addresses a bridge may pay there (decision 0302), each kept only
   * where it is also saved for that chain; none if absent, so no bridge deposit is allowed.
   */
  readonly bridged?: readonly ChainAddresses[];
}

/**
 * A wallet's ceiling: the Privy policy behind the engine's limits. Privy refuses every signature
 * its rules do not allow, whatever the machine asks.
 */
export interface Ceiling {
  /** The chains the ceiling enables, in the order asked. */
  readonly chains: readonly ChainRef[];
  readonly rules: readonly PolicyRule[];
}

/**
 * Why a ceiling cannot be built from a request: no or a repeated chain; a malformed address or
 * more than Privy lists; a negative cap; a call whose function name is too long for a rule name
 * or whose wallet input is no address input, a launch call that pins none, or a sign-in whose
 * rule name is too long, that repeats a launchpad or bounds no byte past its prefix; two calls of one
 * name that differ; a cap whose aggregation is no Privy id; more aggregations than Privy keeps for
 * an app; a bridge target whose inputs are not the function's, that repeats a destination, names no
 * recipient or token, or whose rule name passes Privy's 50 characters; a bridge route whose token
 * that leaves has no 24-hour approval cap on its chain; rules past the bytes one Privy policy
 * holds.
 */
export type CeilingProblem =
  | "no_chain"
  | "repeated_chain"
  | "malformed_address"
  | "too_many_addresses"
  | "negative_cap"
  | "bad_call"
  | "clashing_calls"
  | "bad_cap"
  | "too_many_caps"
  | "bad_bridge"
  | "uncapped_token"
  | "too_large";
