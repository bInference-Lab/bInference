import {
  type AccountRef,
  accountRefSchema,
  type Amount,
  type AssetRef,
  assetRefParts,
  type ChainFamily,
  type DecodedLaunch,
  type DecodedLaunchLock,
  decodedLaunchLockSchema,
  decodedLaunchSchema,
  type DraftCall,
  isSameAccount,
  type Launcher,
  type LaunchOptionValue,
  type TxDraft,
  type WrittenPicture,
  type WrittenWords,
} from "@binference/chain";
import { err, ok, type Result } from "@binference/core";
import type { ApprovalStep, BuildMismatch } from "./build-checks.js";
import { ownCopy } from "./call-venue.js";
import { readCallStep, readEachDraft } from "./read-steps.js";

/** A launch's create call: the launchpad's decoder read what it does from the draft's bytes. */
interface CreateStep {
  readonly kind: "create";
  /** The host's own copy of the draft the launchpad built. */
  readonly draft: TxDraft;
  readonly call: DraftCall;
  readonly launch: DecodedLaunch;
}

/**
 * A step before a launch's create call that reserves the new token's address (decision 0480): the
 * launchpad's lock decoder read what it does from the draft's bytes.
 */
interface LockStep {
  readonly kind: "lock";
  /** The host's own copy of the draft the launchpad built. */
  readonly draft: TxDraft;
  readonly call: DraftCall;
  readonly lock: DecodedLaunchLock;
}

/** One step of a launch's plan, as the host read it. */
export type LaunchStep = ApprovalStep | CreateStep | LockStep;

/** The terms every step of a launch must keep (decision 0235). */
export interface LaunchBounds {
  /** The agent's launch wallet: it signs every step and receives the first buy. */
  readonly wallet: AccountRef;
  /** The launchpad's registry contracts on the wallet's chain, the only ones a step may reach. */
  readonly contracts: readonly AccountRef[];
  readonly nativeAsset: AssetRef;
  readonly name: string;
  readonly symbol: string;
  readonly pair: AssetRef;
  /** The metadata address the upload gave; absent for a launchpad that uploads nothing. */
  readonly metadataUri?: string;
  /**
   * The owner's picture, which a launchpad that writes it into its create call must write; absent
   * for any other launchpad (decision 0279).
   */
  readonly picture?: WrittenPicture;
  /** The description and links the card shows, as a create call writes them on chain. */
  readonly words: WrittenWords;
  /** The launchpad writes the words into its create call, so its decoder must name them. */
  readonly mustWriteWords: boolean;
  /**
   * The launch fee the quote read, in the chain's coin: a lock before the create call pays all of
   * it, else the create call does (decision 0480).
   */
  readonly fee: Amount;
  readonly firstBuy?: Amount;
  /** Each launchpad setting the card shows, by name: an `account` as its account id. */
  readonly options: Readonly<Record<string, LaunchOptionValue>>;
  /** The least of the new token the first buy may accept; with a first buy alone. */
  readonly minOutBase?: bigint;
  /**
   * The launcher declares that its create call's first buy carries no minimum, so the call's own
   * minimum is not checked; the simulation before the card holds it to `minOutBase` (decision 0270).
   */
  readonly noFirstBuyMin?: boolean;
  /** The token the build says its create call makes. */
  readonly token: AssetRef;
  readonly family: ChainFamily;
  /**
   * The flag setting a lock before the create call answers to, which the plan writes by holding
   * the lock or not (decision 0480); absent for a launcher that builds no lock.
   */
  readonly lockSetting?: string;
  /** Now, in epoch milliseconds, which a create call that lapses must lapse after (decision 0479). */
  readonly nowMs: number;
}

// The furthest a create call that lapses may lapse from its build: four.meme's 90 seconds, and 10
// more for its clock running ahead of the host's (decision 0479). The card's close and the queue's
// refusal still count from the lapse the call holds.
const launchLapseMostMs = 100_000;

// A create call that lapses lapses after now and within 100 seconds of it, as four.meme's
// signature does; one that does not lapse passes.
function isLapseRead(launch: DecodedLaunch, bounds: LaunchBounds): boolean {
  const { lapsesAtMs } = launch;
  return (
    lapsesAtMs === undefined ||
    (lapsesAtMs > bounds.nowMs && lapsesAtMs <= bounds.nowMs + launchLapseMostMs)
  );
}

// Launchpad code may throw or answer outside its type; either way the call cannot be read.
function decodeSafely(launcher: Launcher, draft: TxDraft): DecodedLaunch | undefined {
  try {
    const decoded = launcher.decodeLaunch(draft);
    return decoded.ok ? ownCopy(decodedLaunchSchema, decoded.value) : undefined;
  } catch {
    return undefined;
  }
}

// The same for a step that reserves the token's address, from a launcher that builds one.
function decodeLockSafely(launcher: Launcher, draft: TxDraft): DecodedLaunchLock | undefined {
  try {
    const decoded = launcher.decodeLaunchLock?.(draft);
    return decoded?.ok === true ? ownCopy(decodedLaunchLockSchema, decoded.value) : undefined;
  } catch {
    return undefined;
  }
}

/** Who reads a launchpad's drafts: the chain's family and the launchpad's own decoder. */
export interface LaunchReaders {
  readonly family: ChainFamily;
  readonly launcher: Launcher;
}

/**
 * Reads every draft a launchpad built into a step: the host's own copy of the draft, what the
 * chain family reads from it, and, for a call that is no token approval, what the launchpad's
 * decoder reads as its create call or, failing that, its lock decoder as a step that reserves the
 * token's address (decision 0480). No draft, or one draft no reader can read, refuses the plan.
 */
export function readLaunchSteps(
  drafts: readonly TxDraft[],
  readers: LaunchReaders,
): Result<readonly LaunchStep[], "unreadable_step"> {
  return readEachDraft(drafts, (draft) =>
    readCallStep(draft, readers.family, (read, call): CreateStep | LockStep | undefined => {
      const launch = decodeSafely(readers.launcher, read);
      if (launch !== undefined) {
        return { kind: "create", draft: read, call, launch };
      }
      const lock = decodeLockSafely(readers.launcher, read);
      return lock === undefined ? undefined : { kind: "lock", draft: read, call, lock };
    }),
  );
}

function isDeclared(account: AccountRef, bounds: LaunchBounds): boolean {
  return bounds.contracts.some((contract) => isSameAccount(contract, account, bounds.family));
}

// An approval is exact on the first buy's spend, to a registry contract of the launchpad.
function approvalMismatch(step: ApprovalStep, bounds: LaunchBounds): BuildMismatch | undefined {
  const { approval, call } = step;
  if (!isDeclared(approval.spender, bounds)) {
    return "undeclared_contract";
  }
  const { firstBuy } = bounds;
  const isExact =
    firstBuy !== undefined &&
    approval.asset === firstBuy.asset &&
    approval.amountBase === firstBuy.base;
  return isExact && call.nativeValue === 0n ? undefined : "other_approval";
}

// Words a create call writes on chain are the card's, each link at its site; a launchpad that
// writes them must name them.
function isTheWords(launch: DecodedLaunch, bounds: LaunchBounds): boolean {
  const { words } = launch;
  if (words === undefined) {
    return !bounds.mustWriteWords;
  }
  const shown = bounds.words;
  return (
    words.description === shown.description &&
    words.links.website === shown.links.website &&
    words.links.x === shown.links.x &&
    words.links.telegram === shown.links.telegram
  );
}

// The call writes the card's picture, byte for byte, or none when the card shows none written.
function isThePicture(launch: DecodedLaunch, bounds: LaunchBounds): boolean {
  const { picture } = launch;
  const shown = bounds.picture;
  return picture === undefined || shown === undefined
    ? picture === shown
    : picture.contentType === shown.contentType && picture.sha256 === shown.sha256;
}

// The call names the upload's metadata, the card's picture and the card's words.
function isTheContent(launch: DecodedLaunch, bounds: LaunchBounds): boolean {
  return (
    launch.metadataUri === bounds.metadataUri &&
    isThePicture(launch, bounds) &&
    isTheWords(launch, bounds)
  );
}

// A lock pays the whole quoted fee and the create call none of it, or the create call pays it all
// with no lock: no other split (decision 0480).
function paysTheFee(launch: DecodedLaunch, plan: OrderedPlan, bounds: LaunchBounds): boolean {
  const lockFee = plan.lock?.lock.feeBase;
  return lockFee === undefined
    ? launch.feeBase === bounds.fee.base
    : lockFee === bounds.fee.base && launch.feeBase === 0n;
}

// The create call makes the build's token with the launch's words, pair, metadata, picture and fee,
// the fee paid by it and a step before it that reserves the token's address (decision 0480).
function isTheLaunch(launch: DecodedLaunch, plan: OrderedPlan, bounds: LaunchBounds): boolean {
  const isOnChain = assetRefParts(launch.token).chain === assetRefParts(bounds.pair).chain;
  return (
    isOnChain &&
    launch.token === bounds.token &&
    launch.token !== bounds.pair &&
    launch.token !== bounds.nativeAsset &&
    launch.name === bounds.name &&
    launch.symbol === bounds.symbol &&
    launch.pair === bounds.pair &&
    paysTheFee(launch, plan, bounds) &&
    isTheContent(launch, bounds)
  );
}

function accountOf(value: LaunchOptionValue | undefined): AccountRef | undefined {
  const parsed = accountRefSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

// One setting's value as the call writes it: the card's, an account as the same account.
function isSameValue(
  written: LaunchOptionValue | undefined,
  shown: LaunchOptionValue,
  family: ChainFamily,
): boolean {
  const one = accountOf(written);
  const two = accountOf(shown);
  return one === undefined || two === undefined
    ? written === shown
    : isSameAccount(one, two, family);
}

// What the steps write: the create call's settings, and the lock setting, on exactly when a lock
// comes first, which the create call never names (decision 0480). A lock from a launcher with no
// lock setting writes nothing it may: undefined.
function writtenBy(
  plan: OrderedPlan,
  lockSetting: string | undefined,
): Readonly<Record<string, LaunchOptionValue>> | undefined {
  const created = plan.create.launch.options;
  if (lockSetting === undefined) {
    return plan.lock === undefined ? created : undefined;
  }
  return Object.hasOwn(created, lockSetting)
    ? undefined
    : { ...created, [lockSetting]: plan.lock !== undefined };
}

// The steps write every setting the card shows, at its value, and no other (decision 0238).
function isTheSettings(plan: OrderedPlan, bounds: LaunchBounds): boolean {
  const { options, family } = bounds;
  const written = writtenBy(plan, bounds.lockSetting);
  if (written === undefined) {
    return false;
  }
  const names = Object.keys(options);
  return (
    Object.keys(written).length === names.length &&
    names.every(
      (name) => options[name] !== undefined && isSameValue(written[name], options[name], family),
    )
  );
}

// The first buy spends exactly the request's, in the asset it names.
function isTheSpend(spent: Amount | undefined, bounds: LaunchBounds): boolean {
  const { firstBuy } = bounds;
  return spent === undefined || firstBuy === undefined
    ? spent === firstBuy
    : spent.asset === firstBuy.asset && spent.base === firstBuy.base;
}

// The call's value is its part of the fee and a first buy in the chain's coin.
function paysValue(step: CreateStep, bounds: LaunchBounds): boolean {
  const { firstBuy, nativeAsset } = bounds;
  const coin = firstBuy?.asset === nativeAsset ? firstBuy.base : 0n;
  return step.call.nativeValue === step.launch.feeBase + coin;
}

// The first buy keeps its minimum, unless its launcher declares it carries none (decision 0270).
function isBound(minOut: bigint | undefined, bounds: LaunchBounds): boolean {
  return bounds.noFirstBuyMin === true || (minOut ?? 0n) >= (bounds.minOutBase ?? 0n);
}

// The first buy spends exactly the request's, for the wallet, at no less than the minimum.
function buyMismatch(step: CreateStep, bounds: LaunchBounds): BuildMismatch | undefined {
  const bought = step.launch.firstBuy;
  const isForWallet =
    bought === undefined || isSameAccount(bought.recipient, bounds.wallet, bounds.family);
  if (!isForWallet) {
    return "other_recipient";
  }
  if (!isTheSpend(bought?.spend, bounds) || !paysValue(step, bounds)) {
    return "other_amount";
  }
  return isBound(bought?.minOut, bounds) ? undefined : "low_min_out";
}

function createMismatch(plan: OrderedPlan, bounds: LaunchBounds): BuildMismatch | undefined {
  const step = plan.create;
  if (!isDeclared(step.call.target, bounds)) {
    return "undeclared_contract";
  }
  if (!isTheLaunch(step.launch, plan, bounds)) {
    return "other_launch";
  }
  if (!isLapseRead(step.launch, bounds)) {
    return "lapse_unread";
  }
  return isTheSettings(plan, bounds) ? buyMismatch(step, bounds) : "other_settings";
}

// A lock goes to a registry contract of the launchpad, reserves the build's token, and pays exactly
// its fee in the chain's coin (decision 0480).
function lockMismatch(step: LockStep, bounds: LaunchBounds): BuildMismatch | undefined {
  if (!isDeclared(step.call.target, bounds)) {
    return "undeclared_contract";
  }
  if (step.lock.token !== bounds.token) {
    return "other_launch";
  }
  return step.call.nativeValue === step.lock.feeBase ? undefined : "other_amount";
}

/** A launch's plan in its order: a lock, an approval, the create call. */
interface OrderedPlan {
  readonly lock?: LockStep;
  readonly approval?: ApprovalStep;
  readonly create: CreateStep;
}

// After a lock, if any: one create call, or one token approval and then one create call.
function afterLock(steps: readonly LaunchStep[]): Omit<OrderedPlan, "lock"> | undefined {
  const [first, second, ...rest] = steps;
  if (rest.length > 0 || first === undefined) {
    return undefined;
  }
  if (second === undefined) {
    return first.kind === "create" ? { create: first } : undefined;
  }
  return first.kind === "approval" && second.kind === "create"
    ? { approval: first, create: second }
    : undefined;
}

// A launch's plan is at most one lock, then at most one token approval, then one create call.
function orderOf(steps: readonly LaunchStep[]): OrderedPlan | undefined {
  const [first, ...rest] = steps;
  if (first?.kind !== "lock") {
    return afterLock(steps);
  }
  const plan = afterLock(rest);
  return plan === undefined ? undefined : { lock: first, ...plan };
}

/**
 * The build checks of a token launch (decision 0235). Every step goes from the launch wallet on
 * its chain; the plan is at most one lock, then at most one token approval, then one create call;
 * a lock goes to a registry contract of the launchpad, reserves the build's token and pays its fee
 * (decision 0480); the approval is exact on the first buy's spend, to a registry contract of the
 * launchpad; the create call goes to one of its registry contracts, makes the build's token with
 * the launch's name, symbol, pair, metadata, the card's picture when it writes one into the call
 * (decision 0279), and, when it writes them on chain, the card's description and links (decision
 * 0275); with the lock, it writes every launchpad setting at the card's value (decision 0238) and
 * pays exactly the quoted fee; and it buys exactly the first buy for the wallet at no less than its
 * minimum, unless the launcher declares that its first buy carries none (decision 0270); a create
 * call that lapses lapses after now and within 100 seconds (decision 0479). Gives the create
 * call's launch, or the first check that fails.
 */
export function checkLaunchSteps(
  steps: readonly LaunchStep[],
  bounds: LaunchBounds,
): Result<DecodedLaunch, BuildMismatch> {
  const isFromWallet = (draft: TxDraft): boolean =>
    draft.chain === assetRefParts(bounds.pair).chain &&
    isSameAccount(draft.from, bounds.wallet, bounds.family);
  if (!steps.every((step) => isFromWallet(step.draft))) {
    return err("other_sender");
  }
  const plan = orderOf(steps);
  if (plan === undefined) {
    return err("step_order");
  }
  const mismatch =
    (plan.lock === undefined ? undefined : lockMismatch(plan.lock, bounds)) ??
    (plan.approval === undefined ? undefined : approvalMismatch(plan.approval, bounds)) ??
    createMismatch(plan, bounds);
  return mismatch === undefined ? ok(plan.create.launch) : err(mismatch);
}
