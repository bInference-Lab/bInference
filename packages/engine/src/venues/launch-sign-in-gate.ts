import {
  fitsSignInTemplate,
  type LaunchSignIn,
  type SignInTemplate,
} from "@binference/chain/sign-in";
import { err, type Result } from "@binference/core";

/**
 * Why a launch's upload ended at its sign-in (decision 0477): custody or the signer refused to
 * sign it, the launchpad asked a message its template does not fit, custody signs no sign-in at
 * all, or the sign-in failed with no answer.
 */
export type SignInFailure =
  | "sign_in_refused"
  | "sign_in_unfit"
  | "sign_in_unsupported"
  | "sign_in_failed";

/**
 * A launch's sign-in as custody answers it (decision 0477): the signature, `refused`, or
 * `unsupported` from a custodian that signs no sign-in. A fault rejects.
 */
export type CustodySignIn = (
  message: string,
  options: { readonly signal: AbortSignal },
) => Promise<Result<string, "refused" | "unsupported">>;

/** A launch's sign-in as the host hands it to the launcher, and what became of it. */
export interface SignInGate {
  readonly signIn: LaunchSignIn;
  /** Signs nothing from now on: the pin's call ended. */
  close(): void;
  /** How the sign-in failed, the first time it did; `undefined` while none failed. */
  failure(): SignInFailure | undefined;
}

/**
 * Holds a launch's sign-in to its launchpad's template, to the pin's call and to one message
 * (decisions 0477 and 0479): a message the template does not fit, a second message, or one asked
 * once the call ended, is refused without asking custody. Each refusal or fault of the sign-in is
 * kept by its kind, so the host ends the launch's upload with the first whatever the launcher
 * answers; the launcher hears only `refused`, and a fault still rejects to it.
 */
export function gateSignIn(template: SignInTemplate, signIn: CustodySignIn): SignInGate {
  let open = true;
  let asked = false;
  let failed: SignInFailure | undefined;
  const fail = (failure: SignInFailure): void => {
    failed ??= failure;
  };
  return {
    async signIn(message, options): Promise<Result<string, "refused">> {
      const isFirst = !asked;
      asked = true;
      if (!open || !isFirst || !fitsSignInTemplate(template, message)) {
        fail(open ? "sign_in_unfit" : "sign_in_refused");
        return err("refused");
      }
      try {
        const signed = await signIn(message, options);
        if (signed.ok) {
          return signed;
        }
        fail(signed.error === "unsupported" ? "sign_in_unsupported" : "sign_in_refused");
        return err("refused");
      } catch (fault) {
        fail("sign_in_failed");
        throw fault;
      }
    },
    close: () => {
      open = false;
    },
    failure: () => failed,
  };
}
