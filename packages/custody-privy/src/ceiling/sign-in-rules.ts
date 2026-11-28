import { err, ok, type Result } from "@binference/core";
import type { CeilingProblem, CeilingSignIn, LaunchCeiling } from "./ceiling.js";
import { type HeldRule, valuesOf } from "./held-rules.schema.js";
import { allowMessage, type PolicyRule } from "./policy-rule.js";

// A rule's name holds at most 50 characters.
const maxRuleName = 50;
const signInPrefix = "Launch sign-in ";
const encoder = new TextEncoder();

/** The name of a launchpad's sign-in rule on a chain (decision 0477). */
function signInRuleName(venue: string, chainId: string): string {
  return `${signInPrefix}${venue}, chain ${chainId}`;
}

/** Whether a rule is a launchpad's sign-in rule, on the chain when one is given. */
export function isSignInRule(rule: Pick<HeldRule, "name">, chainId?: string): boolean {
  const suffix =
    chainId === undefined
      ? /, chain \d{1,10}$/.test(rule.name)
      : rule.name.endsWith(`, chain ${chainId}`);
  return rule.name.startsWith(signInPrefix) && suffix;
}

function fits(signIn: CeilingSignIn, chainId: string): boolean {
  const prefixBytes = BigInt(encoder.encode(signIn.prefix).length);
  return (
    signIn.prefix !== "" &&
    signIn.mostBytes > prefixBytes &&
    signIn.mostBytes < 10_000n &&
    signInRuleName(signIn.venue, chainId).length <= maxRuleName
  );
}

/**
 * A launch wallet's sign-ins on one chain, checked, as its launch rules hold them, none for none:
 * each launchpad once, each prefix bound to more bytes than it takes, and each rule's name within
 * Privy's 50 characters; else `bad_call`.
 */
export function checkedSignIns(
  signIns: readonly CeilingSignIn[],
  chainId: string,
): Result<Pick<LaunchCeiling, "signIns">, CeilingProblem> {
  const venues = new Set(signIns.map((signIn) => signIn.venue));
  if (venues.size !== signIns.length || !signIns.every((signIn) => fits(signIn, chainId))) {
    return err("bad_call");
  }
  return ok(signIns.length === 0 ? {} : { signIns });
}

/**
 * The rules of a launch wallet's sign-ins on one chain (decision 0477): one `personal_sign` rule
 * per launchpad, its message starting with the prefix and at most its bytes long.
 */
export function signInRules(
  signIns: readonly CeilingSignIn[],
  chainId: string,
): readonly PolicyRule[] {
  return signIns.map((signIn) => allowMessage(signInRuleName(signIn.venue, chainId), signIn));
}

// One sign-in rule as built: its launchpad from its name, its prefix and its bytes from its two
// message conditions; undefined when it is otherwise.
function heldSignIn(rule: HeldRule, chainId: string): CeilingSignIn | undefined {
  const venue = rule.name.slice(signInPrefix.length, -`, chain ${chainId}`.length);
  const [prefix] = valuesOf(rule, "content", "starts_with");
  const [bytes] = valuesOf(rule, "byte_length", "lte");
  const sources = rule.conditions.every((condition) => condition.fieldSource === "message");
  if (prefix === undefined || bytes === undefined || !/^\d{1,4}$/.test(bytes) || !sources) {
    return undefined;
  }
  return rule.conditions.length === 2 ? { venue, prefix, mostBytes: BigInt(bytes) } : undefined;
}

/**
 * The sign-ins a chain's rules hold, each as built; undefined when one cannot be read as one.
 */
export function heldSignInsOf(
  read: readonly HeldRule[],
  chainId: string,
): readonly CeilingSignIn[] | undefined {
  const held = read
    .filter((rule) => isSignInRule(rule, chainId))
    .map((rule) => heldSignIn(rule, chainId));
  const parsed = held.flatMap((item) => (item === undefined ? [] : [item]));
  return parsed.length === held.length ? parsed : undefined;
}
