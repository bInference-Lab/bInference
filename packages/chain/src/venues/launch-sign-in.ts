import type { Result } from "@binference/core";

/**
 * Signs a launchpad's sign-in message from one launch's launch wallet (decision 0477), so the
 * launcher logs in to its launchpad's API before it uploads. The engine hands it to a launcher's
 * `pin` only for a launchpad whose template the chain's data holds, and only for that call: once
 * the call ends it signs nothing. It answers the signature as the wallet's family writes it, or
 * `refused` when the message fits no template or custody or the signer refuses it; it rejects on
 * a fault, and with the signal's reason once the signal aborts.
 */
export type LaunchSignIn = (
  message: string,
  options: { readonly signal: AbortSignal },
) => Promise<Result<string, "refused">>;

/** What a launcher's `pin` takes beside its request. */
export interface LaunchPinOptions {
  readonly signal: AbortSignal;
  /** The launch's sign-in, for a launchpad whose template the chain's data holds; else absent. */
  readonly signIn?: LaunchSignIn;
}
