import { err, type Id, ok, type Result } from "@binference/core";
import { type AccountRef, accountRefParts } from "../caip/account-ref.js";
import type { Signer } from "../ports.js";
import type { LaunchpadSignInRequest } from "../sign-in-request.js";
import type { DaySumsRefusal, SignerLock, SignOutcome } from "../sign-outcome.js";
import type { SignRequest } from "../sign-request.js";
import { type ChainSignIn, fitsSignInTemplate } from "../signing/sign-in-template.js";
import { signFake, signInFake } from "./fake-signing-scheme.js";

/**
 * A signer for tests, shaped like a signer service: it holds each wallet's account, signs as the
 * fake family expects, refuses a wallet once its owner removed the signer from it, and answers
 * over the user's 24-hour sums or locked as a test sets it. It signs a launchpad's sign-in only
 * from a launch wallet a test names, for a template a test gives.
 */
export interface FakeSigner extends Signer {
  /** Removes this signer from a wallet, as its owner may at any time; later signing is refused. */
  removeFrom(wallet: Id<"wal">): void;
  /** Answers every later signature `over_sums` with these sums, or signs again once `undefined`. */
  fillSums(sums: DaySumsRefusal | undefined): void;
  /** Answers every later signature `locked` with this reason, or signs again once `undefined`. */
  lock(reason: SignerLock | undefined): void;
}

/** The launch wallets a fake signer holds, and the sign-in templates it signs (decision 0477). */
export interface FakeSignInOptions {
  /** The wallets of the launch role among those it holds; none when absent. */
  readonly launchWallets?: ReadonlySet<Id<"wal">>;
  /** The templates whose sign-ins it signs from a launch wallet; none when absent. */
  readonly signIns?: readonly ChainSignIn[];
}

/** What the fake answers from: its wallets, the ones it was removed from, and what a test set. */
interface FakeView {
  readonly wallets: ReadonlyMap<Id<"wal">, AccountRef>;
  readonly removed: ReadonlySet<Id<"wal">>;
  readonly sums?: DaySumsRefusal;
  readonly lock?: SignerLock;
}

function signedOf(state: FakeView, request: SignRequest): SignOutcome {
  const account = state.wallets.get(request.wallet);
  if (account === undefined) {
    return err("unknown_wallet");
  }
  const { lock, sums } = state;
  if (lock !== undefined) {
    return { ...err("locked"), lock };
  }
  if (sums !== undefined) {
    return { ...err("over_sums"), sums };
  }
  const refused = state.removed.has(request.wallet) || request.tx.from !== account;
  return refused ? err("refused") : ok(signFake(request.tx, accountRefParts(account).address));
}

// A sign-in signs from a launch wallet on the request's chain, once the message fits its
// launchpad's template there; nothing else does.
function signedInOf(
  state: FakeView & FakeSignInOptions,
  request: LaunchpadSignInRequest,
): Result<string, "unknown_wallet" | "refused"> {
  const account = state.wallets.get(request.wallet);
  if (account === undefined || accountRefParts(account).chain !== request.chain) {
    return err("unknown_wallet");
  }
  const template = state.signIns?.find(
    (item) => item.chain === request.chain && item.venue === request.launchpad,
  );
  const fits =
    template !== undefined &&
    state.launchWallets?.has(request.wallet) === true &&
    !state.removed.has(request.wallet) &&
    fitsSignInTemplate(template, request.message);
  return fits ? ok(signInFake(request.message, accountRefParts(account).address)) : err("refused");
}

/**
 * Creates a {@link FakeSigner} that holds the given wallets, each with its one account, and signs
 * the sign-ins `signIns` names from the launch wallets among them.
 */
export function createFakeSigner(
  wallets: ReadonlyMap<Id<"wal">, AccountRef>,
  signIns: FakeSignInOptions = {},
): FakeSigner {
  const removed = new Set<Id<"wal">>();
  const answers: { sums?: DaySumsRefusal; lock?: SignerLock } = {};
  return {
    async account(wallet, chain, options) {
      options.signal.throwIfAborted();
      const account = wallets.get(wallet);
      const onChain = account !== undefined && accountRefParts(account).chain === chain;
      return await Promise.resolve(onChain ? ok(account) : err("unknown_wallet"));
    },
    async signTransaction(request, options) {
      options.signal.throwIfAborted();
      return await Promise.resolve(signedOf({ wallets, removed, ...answers }, request));
    },
    async signLaunchpadSignIn(request, options) {
      options.signal.throwIfAborted();
      return await Promise.resolve(signedInOf({ wallets, removed, ...signIns }, request));
    },
    removeFrom: (wallet) => {
      removed.add(wallet);
    },
    fillSums: (sums) => {
      if (sums === undefined) {
        delete answers.sums;
        return;
      }
      answers.sums = sums;
    },
    lock: (reason) => {
      if (reason === undefined) {
        delete answers.lock;
        return;
      }
      answers.lock = reason;
    },
  };
}
