import { type JsonValue, jsonValueSchema } from "@binference/core";
import { describe, expect, it } from "vitest";
import { testCeilingRequest, testLaunchCeilingRequest } from "../testing/custody-fixtures.js";
import { fakePolicyBodySchema, fakeRuleSchema } from "../testing/fake-privy-request.schema.js";
import { testSignIn, withSignIn } from "../testing/sign-in-fixtures.js";
import { buildCeiling } from "./build-ceiling.js";
import type { CeilingRequest, CeilingSignIn } from "./ceiling.js";
import { policyRuleJson } from "./policy-rule.js";
import { isBuiltCeiling, readCeiling } from "./read-ceiling.js";

function rulesOf(request: CeilingRequest): readonly JsonValue[] {
  const ceiling = buildCeiling(request);
  return ceiling.ok ? ceiling.value.rules.map(policyRuleJson) : [];
}

// The sign-in rule as written out by hand from decision 0477 and Privy's policy docs: a
// `personal_sign` whose message starts with the prefix and is at most its bytes long.
const signInRule = {
  name: "Launch sign-in fourmeme, chain 56",
  method: "personal_sign",
  action: "ALLOW",
  conditions: [
    {
      field_source: "message",
      field: "content",
      operator: "starts_with",
      value: "You are sign in Meme ",
    },
    { field_source: "message", field: "byte_length", operator: "lte", value: "27" },
  ],
};

// The launch request's one chain with these launch rules.
function withLaunch(
  launch: NonNullable<CeilingRequest["chains"][number]["launch"]>,
): CeilingRequest {
  const request = testLaunchCeilingRequest();
  const [chain] = request.chains;
  if (chain === undefined) {
    throw new Error("The test request has a chain.");
  }
  return { ...request, chains: [{ ...chain, launch }] };
}

// The launch request with these sign-ins beside its launch calls.
function withSignIns(signIns: readonly CeilingSignIn[]): CeilingRequest {
  const [chain] = testLaunchCeilingRequest().chains;
  if (chain?.launch === undefined) {
    throw new Error("The test request has launch rules.");
  }
  return withLaunch({ ...chain.launch, signIns });
}

// Where the sign-in rule sits among a launch wallet's rules: after its two calls and its approvals.
const signInAt = 6;

describe("a launch wallet's sign-in rule", () => {
  it("adds one personal_sign rule to the launch rules, and Privy's schema takes it", () => {
    const rules = rulesOf(withSignIn(testLaunchCeilingRequest()));
    const launch = rulesOf(testLaunchCeilingRequest());
    expect(rules).toStrictEqual(launch.toSpliced(signInAt, 0, signInRule));
    expect(fakeRuleSchema.safeParse(signInRule).success).toBe(true);
    const body = { version: "1.0", name: "binference ceiling", chain_type: "ethereum", rules };
    expect(fakePolicyBodySchema.safeParse(body).success).toBe(true);
  });

  it("is in no agent wallet's ceiling", () => {
    const rules = rulesOf(withSignIn(testCeilingRequest()));
    expect(JSON.stringify(rules)).not.toContain("personal_sign");
  });

  it("reads back as built, as a launch wallet's rule", () => {
    const rules = rulesOf(withSignIn(testLaunchCeilingRequest()));
    expect(isBuiltCeiling(rules)).toBe(true);
    expect(readCeiling(rules)?.isLaunch).toBe(true);
  });

  it("makes a ceiling of the main rules and a sign-in alone a launch wallet's", () => {
    const rules = rulesOf(
      withLaunch({ calls: [], approvesAnySpender: false, signIns: [testSignIn] }),
    );
    expect([isBuiltCeiling(rules), readCeiling(rules)?.isLaunch]).toStrictEqual([true, true]);
  });

  it("reads each sign-in back with its chain, prefix and bytes, so a looser one reads apart", () => {
    const rules = rulesOf(withSignIn(testLaunchCeilingRequest()));
    const looser = rulesOf(withSignIns([{ ...testSignIn, prefix: "Y", mostBytes: 9999n }]));
    expect([readCeiling(rules)?.signIns, readCeiling(looser)?.signIns]).toStrictEqual([
      [{ chainId: "56", venue: "fourmeme", prefix: "You are sign in Meme ", mostBytes: 27n }],
      [{ chainId: "56", venue: "fourmeme", prefix: "Y", mostBytes: 9999n }],
    ]);
    expect(readCeiling(rulesOf(testLaunchCeilingRequest()))).not.toHaveProperty("signIns");
  });

  it("is no built ceiling once a condition goes or its bytes are no count it writes", () => {
    const rules = rulesOf(withSignIn(testLaunchCeilingRequest()));
    const text = JSON.stringify(rules).replace('"value":"27"', '"value":"99999"');
    const unwritten = jsonValueSchema.array().parse(JSON.parse(text));
    const unbound = rules.toSpliced(signInAt, 1, {
      ...signInRule,
      conditions: signInRule.conditions.slice(0, 1),
    });
    expect([isBuiltCeiling(unwritten), isBuiltCeiling(unbound)]).toStrictEqual([false, false]);
  });

  it.each([
    ["the same launchpad twice", [testSignIn, testSignIn]],
    ["no byte past its prefix", [{ ...testSignIn, mostBytes: 21n }]],
    ["no prefix", [{ ...testSignIn, prefix: "", mostBytes: 6n }]],
    ["a name past Privy's 50 characters", [{ ...testSignIn, venue: "v".repeat(30) }]],
  ])("refuses a sign-in with %s", (_name, signIns) => {
    expect(buildCeiling(withSignIns(signIns))).toStrictEqual({ ok: false, error: "bad_call" });
  });
});
