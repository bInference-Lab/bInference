import { signInMostBytes } from "@binference/chain/sign-in";
import { callsOutsideCeiling, ceilingRuleHolds } from "../limits/limit-ceiling.js";
import type { LaunchRun } from "./launch-run.js";

/**
 * Whether the launch wallet's ceiling, as last read back, lacks a call this launch makes that only
 * a launch wallet makes on the launchpad, such as its create call (decisions 0271 and 0480), or
 * the sign-in its API needs, as one rule with the template's prefix and its most bytes (decision
 * 0477): custody would refuse it after the upload began, or a rule an older template wrote would.
 * A wallet the install no longer lists lacks every one.
 */
export async function isCeilingLacking(run: LaunchRun): Promise<boolean> {
  const { options, resolved, signal } = run;
  const { host } = options.launch;
  const calls = host.launchWalletCalls(resolved.request.venue, resolved.launchSettings);
  const signIn = host.signInOf(resolved.request.venue, resolved.chain.ref);
  const install = await options.install?.read({ signal });
  const wallet = install?.wallets.find((item) => item.id === resolved.wallet);
  if (wallet === undefined) {
    return calls.length > 0 || signIn !== undefined;
  }
  const lacksSignIn =
    signIn !== undefined &&
    !ceilingRuleHolds(wallet, [signIn.prefix, String(signInMostBytes(signIn))]);
  return lacksSignIn || callsOutsideCeiling(wallet, calls).length > 0;
}
