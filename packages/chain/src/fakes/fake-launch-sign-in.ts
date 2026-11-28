import { BinferenceError } from "@binference/core";
import type { LaunchPinOptions } from "../venues/launch-sign-in.js";

/**
 * Logs in to a fake launchpad's API with `message` through the pin's sign-in, as a launchpad whose
 * API needs one does (decision 0477): with no sign-in, or one refused, the login fails and the pin
 * throws. Answers the signature.
 */
export async function fakeLogIn(message: string, options: LaunchPinOptions): Promise<string> {
  const signed = await options.signIn?.(message, { signal: options.signal });
  if (signed?.ok !== true) {
    throw new BinferenceError({
      code: "venue.login_failed",
      message: "The fake launchpad's API refused the login.",
    });
  }
  return signed.value;
}
