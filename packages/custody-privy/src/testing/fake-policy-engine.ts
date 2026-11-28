import type { Hex } from "viem";
import { readCalldataField } from "./fake-calldata.schema.js";
import type { FakeCondition, FakeRule } from "./fake-privy-request.schema.js";

/** A transaction as the fake's policy engine reads it from an `eth_signTransaction` body. */
export interface PolicyInput {
  readonly method: string;
  /** `to` verbatim, in the case the request wrote it. */
  readonly to: string;
  readonly valueWei: bigint;
  readonly chainId: bigint;
  readonly data: Hex;
  /** The address of the wallet that signs, for `{{wallet.address}}`. */
  readonly walletAddress: string;
  /** A `personal_sign` request's message, decoded, and its length in bytes; absent for any other. */
  readonly message?: { readonly content: string; readonly byteLength: bigint };
}

type Compared = string | bigint;

/**
 * The sum a reference condition compares, for an aggregation and a request: what the aggregation
 * holds over its window plus what the request would add. Undefined for an aggregation the app no
 * longer holds, whose conditions then fail.
 */
export type FakeReferences = (aggregation: string, input: PolicyInput) => bigint | undefined;

const aggregationPrefix = "aggregation.";

const walletVariable = "{{wallet.address}}";

const numeric: Readonly<
  Partial<Record<FakeCondition["operator"], (left: bigint, right: bigint) => boolean>>
> = {
  gt: (left, right) => left > right,
  gte: (left, right) => left >= right,
  lt: (left, right) => left < right,
  lte: (left, right) => left <= right,
};

function asNumber(text: string): bigint | undefined {
  return /^(?:0x[0-9a-fA-F]+|[0-9]+)$/.test(text) ? BigInt(text) : undefined;
}

const caseless = /^0x(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/;

// Privy compares an EVM address in `to` or a calldata argument in any case ("Condition sets",
// docs.privy.io), and a `bytes32` argument too (seen on its test app, 2026-10-31); every other
// string exactly. Numbers compare as numbers whatever their base.
function comparable(text: string): string {
  return caseless.test(text) ? text.toLowerCase() : text;
}

function holds(left: Compared, condition: FakeCondition, input: PolicyInput): boolean {
  const values = [condition.value]
    .flat()
    .map((value) => (value === walletVariable ? input.walletAddress : value));
  const right = typeof left === "bigint" ? values.map(asNumber) : values.map(comparable);
  if (typeof left === "string") {
    return stringHolds(comparable(left), condition, right);
  }
  const [first] = right;
  if (condition.operator === "eq") {
    return first === left;
  }
  if (condition.operator === "in") {
    return right.some((item) => item === left);
  }
  if (condition.operator === "in_condition_set") {
    return false;
  }
  const compare = numeric[condition.operator];
  return typeof first === "bigint" && compare !== undefined && compare(left, first);
}

function stringHolds(
  left: string,
  condition: FakeCondition,
  right: readonly (string | bigint | undefined)[],
): boolean {
  if (condition.operator === "eq") {
    return right[0] === left;
  }
  return condition.operator === "in" && right.some((item) => item === left);
}

function transactionField(field: string, input: PolicyInput): Compared | undefined {
  switch (field) {
    case "to":
      return input.to;
    case "value":
      return input.valueWei;
    case "chain_id":
      return input.chainId;
    default:
      return undefined;
  }
}

function fieldOf(
  condition: FakeCondition,
  input: PolicyInput,
  references: FakeReferences | undefined,
): Compared | undefined {
  if (condition.field_source === "reference") {
    return references?.(condition.field.slice(aggregationPrefix.length), input);
  }
  return condition.field_source === "ethereum_transaction"
    ? transactionField(condition.field, input)
    : readCalldataField(condition.abi ?? [], condition.field, input.data);
}

const contentChecks: Readonly<
  Partial<Record<FakeCondition["operator"], (content: string, value: string) => boolean>>
> = {
  eq: (content, value) => content === value,
  contains: (content, value) => content.includes(value),
  starts_with: (content, value) => content.startsWith(value),
  ends_with: (content, value) => content.endsWith(value),
};

const lengthChecks: Readonly<
  Partial<Record<FakeCondition["operator"], (left: bigint, right: bigint) => boolean>>
> = {
  ...numeric,
  eq: (left, right) => left === right,
};

// A message condition, as Privy reads one: its content compared case by case, its length in bytes
// as a number; a request with no message meets none.
function messageHolds(condition: FakeCondition, input: PolicyInput): boolean {
  const { message } = input;
  const values = [condition.value].flat();
  if (message === undefined) {
    return false;
  }
  if (condition.field === "content") {
    const check = contentChecks[condition.operator];
    return condition.operator === "in"
      ? values.includes(message.content)
      : check !== undefined && values.some((value) => check(message.content, value));
  }
  const [bound] = values.map(asNumber);
  const check = lengthChecks[condition.operator];
  return bound !== undefined && check !== undefined && check(message.byteLength, bound);
}

// Privy fails closed: a DENY rule's calldata condition that cannot decode the call's data holds,
// so the rule denies a plain send as well (seen on a Privy app, 2026-10-07).
function conditionHolds(
  condition: FakeCondition,
  input: PolicyInput,
  rule: { readonly action: FakeRule["action"]; readonly references?: FakeReferences | undefined },
): boolean {
  if (condition.field_source === "message") {
    return messageHolds(condition, input);
  }
  const left = fieldOf(condition, input, rule.references);
  const { action } = rule;
  if (left === undefined) {
    return action === "DENY" && condition.field_source === "ethereum_calldata";
  }
  return holds(left, condition, input);
}

/**
 * Whether every condition of an aggregation holds for a request, as an `ALLOW` rule's would:
 * calldata the ABI cannot decode fails its condition.
 */
export function conditionsHold(conditions: readonly FakeCondition[], input: PolicyInput): boolean {
  return conditions.every((condition) => conditionHolds(condition, input, { action: "ALLOW" }));
}

/**
 * Privy's policy semantics: only the rules of the request's method (or `*`) apply; a rule applies
 * when every condition holds; a `DENY` that applies wins; with no `ALLOW` that applies, the
 * request is denied. A `DENY` rule whose calldata condition cannot decode the data applies. A
 * reference condition compares the sum `references` gives, and fails without one.
 */
export function evaluatePolicy(
  rules: readonly FakeRule[],
  input: PolicyInput,
  references?: FakeReferences,
): "ALLOW" | "DENY" {
  const applying = rules.filter(
    (rule) =>
      (rule.method === input.method || rule.method === "*") &&
      rule.conditions.every((condition) =>
        conditionHolds(condition, input, { action: rule.action, references }),
      ),
  );
  if (applying.some((rule) => rule.action === "DENY")) {
    return "DENY";
  }
  return applying.some((rule) => rule.action === "ALLOW") ? "ALLOW" : "DENY";
}
