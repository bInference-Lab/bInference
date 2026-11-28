import type { SignInAuthorizeInput } from "@binference/chain/sign-in";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fixtureNowMs, fixtureSettings, signInFixture } from "../testing/sign-fixtures.js";
import { checkSignIn } from "./sign-in-rule.js";

const context = { settings: fixtureSettings, nowMs: fixtureNowMs };
const prefix = "You are sign in Meme ";

// The oracle, written apart from the rule from decision 0477 alone: the fixture launchpad's
// prefix, then one to six ASCII digits, from a launch wallet, and nothing else.
const signedByDecision = /^You are sign in Meme [0-9]{1,6}$/;

function decisionSigns(message: string, role: string | undefined, launchpad: string): boolean {
  return role === "launch" && launchpad === "fourmeme" && signedByDecision.test(message);
}

const messages = fc.oneof(
  fc.stringMatching(/^[0-9]{0,8}$/).map((nonce) => `${prefix}${nonce}`),
  fc.string({ unit: "binary", maxLength: 12 }).map((tail) => `${prefix}${tail}`),
  fc.string({ unit: "binary", maxLength: 40 }),
  fc
    .tuple(
      fc.nat({ max: prefix.length - 1 }),
      fc.string({ unit: "binary", minLength: 1, maxLength: 2 }),
    )
    .map(([at, swap]) => `${prefix.slice(0, at)}${swap}${prefix.slice(at + 1)}123456`),
  fc.stringMatching(/^[0-9]{1,6}$/).map((nonce) => `${prefix.toUpperCase()}${nonce}`),
);

const roles = fc.constantFrom(undefined, "launch" as const, "bridge" as const);
const launchpads = fc.constantFrom("fourmeme", "flap");

function askedOf(
  message: string,
  role: "launch" | "bridge" | undefined,
  launchpad: string,
): SignInAuthorizeInput {
  const fixture = signInFixture(message);
  const { role: _role, ...wallet } = fixture.wallet;
  return { ...fixture, launchpad, wallet: role === undefined ? wallet : { ...wallet, role } };
}

describe("the sign-in exception of rule 4, against an oracle written apart", () => {
  it("signs exactly the messages the decision names, from a launch wallet, for its launchpad", () => {
    fc.assert(
      fc.property(messages, roles, launchpads, (message, role, launchpad) => {
        const signed = checkSignIn(askedOf(message, role, launchpad), context) === undefined;
        expect(signed).toBe(decisionSigns(message, role, launchpad));
      }),
      { numRuns: 2000 },
    );
  });
});
