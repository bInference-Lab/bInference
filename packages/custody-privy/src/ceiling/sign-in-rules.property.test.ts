import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  testAddresses,
  testCeilingRequest,
  testLaunchCeilingRequest,
} from "../testing/custody-fixtures.js";
import { evaluatePolicy, type PolicyInput } from "../testing/fake-policy-engine.js";
import { fakePolicyBodySchema, type FakeRule } from "../testing/fake-privy-request.schema.js";
import { withSignIn } from "../testing/sign-in-fixtures.js";
import { buildCeiling } from "./build-ceiling.js";
import type { CeilingRequest } from "./ceiling.js";
import { policyRuleJson } from "./policy-rule.js";

function rulesOf(request: CeilingRequest): readonly FakeRule[] {
  const ceiling = buildCeiling(request);
  const rules = ceiling.ok ? ceiling.value.rules.map(policyRuleJson) : [];
  const body = { version: "1.0", name: "binference ceiling", chain_type: "ethereum", rules };
  return fakePolicyBodySchema.parse(body).rules;
}

const encoder = new TextEncoder();

function personalSign(content: string): PolicyInput {
  const byteLength = BigInt(encoder.encode(content).length);
  return {
    method: "personal_sign",
    to: "",
    valueWei: 0n,
    chainId: 0n,
    data: "0x",
    walletAddress: testAddresses.router,
    message: { content, byteLength },
  };
}

// The oracle, from decision 0477 and Privy's policy docs alone: a message that starts with the
// prefix, case by case, and takes at most 27 bytes, the prefix's 21 and six more.
function decisionAllows(content: string): boolean {
  return content.startsWith("You are sign in Meme ") && encoder.encode(content).length <= 27;
}

const prefix = "You are sign in Meme ";
const messages = fc.oneof(
  fc.string({ unit: "binary", maxLength: 12 }).map((tail) => `${prefix}${tail}`),
  fc.stringMatching(/^[0-9]{0,9}$/).map((nonce) => `${prefix}${nonce}`),
  fc.string({ unit: "binary", maxLength: 40 }),
);

const launchRules = rulesOf(withSignIn(testLaunchCeilingRequest()));
const mainRules = rulesOf(testCeilingRequest());

describe("a sign-in rule under Privy's policy engine", () => {
  it("allows exactly a message of its prefix within its bytes from a launch wallet", () => {
    fc.assert(
      fc.property(messages, (content) => {
        const verdict = evaluatePolicy(launchRules, personalSign(content));
        expect(verdict === "ALLOW").toBe(decisionAllows(content));
      }),
      { numRuns: 1000 },
    );
  });

  it("allows no message from an agent wallet", () => {
    fc.assert(
      fc.property(messages, (content) => {
        expect(evaluatePolicy(mainRules, personalSign(content))).toBe("DENY");
      }),
      { numRuns: 300 },
    );
  });
});
