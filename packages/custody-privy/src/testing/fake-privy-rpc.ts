import { authorizationPayload, type PrivyHeaders } from "@binference/chain";
import {
  type HttpRequest,
  type HttpResponse,
  type JsonValue,
  jsonValueSchema,
} from "@binference/core";
import { hexToBigInt, hexToBytes, hexToNumber } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { namedAggregations, recordSigned, referencesOf } from "./fake-aggregations.js";
import { authorizingParty, type FakeParty } from "./fake-authorization.js";
import { evaluatePolicy, type PolicyInput } from "./fake-policy-engine.js";
import { answer, failure } from "./fake-privy-answers.js";
import {
  type FakeMessage,
  fakeMessageBodySchema,
  type FakeQuantity,
  type FakeTransaction,
  fakeSignBodySchema,
  parseJsonText,
} from "./fake-privy-request.schema.js";
import type { FakePrivyState, FakeWallet } from "./fake-privy-state.js";

const signatureHeader = "privy-authorization-signature";

/** The authorization signatures a request carries, comma separated as Privy takes them. */
export function signaturesOf(request: HttpRequest): readonly string[] {
  return (request.headers?.[signatureHeader] ?? "").split(",").filter((item) => item !== "");
}

function bigOf(quantity: FakeQuantity): bigint {
  return typeof quantity === "number" ? BigInt(quantity) : hexToBigInt(quantity);
}

function smallOf(quantity: FakeQuantity): number {
  return typeof quantity === "number" ? quantity : hexToNumber(quantity);
}

/**
 * The headers a signature covers, as Privy's docs list them: the app id, and the idempotency key
 * and the expiry when the request has them. Other `privy-` headers, such as the SDK's
 * `privy-client`, are not covered.
 */
export function signedHeaders(request: HttpRequest): PrivyHeaders {
  const headers = request.headers ?? {};
  const key = headers["privy-idempotency-key"];
  const expiry = headers["privy-request-expiry"];
  return {
    "privy-app-id": headers["privy-app-id"] ?? "",
    ...(key === undefined ? {} : { "privy-idempotency-key": key }),
    ...(expiry === undefined ? {} : { "privy-request-expiry": expiry }),
  };
}

function policiesFor(wallet: FakeWallet, party: FakeParty): readonly string[] {
  return party.kind === "signer" && party.signer.overridePolicyIds !== undefined
    ? party.signer.overridePolicyIds
    : wallet.policyIds;
}

function policyInputOf(wallet: FakeWallet, tx: FakeTransaction): PolicyInput {
  return {
    method: "eth_signTransaction",
    to: tx.to,
    valueWei: bigOf(tx.value ?? 0),
    chainId: bigOf(tx.chain_id),
    data: tx.data ?? "0x",
    walletAddress: wallet.address,
  };
}

// The bytes Privy signs for a message: its UTF-8, or its hex decoded.
function messageBytes(message: FakeMessage): Uint8Array {
  return message.encoding === "hex"
    ? hexToBytes(`0x${message.message}`)
    : new TextEncoder().encode(message.message);
}

// A `personal_sign` request as the policy engine reads it: no transaction, its message decoded.
function messageInputOf(wallet: FakeWallet, message: FakeMessage): PolicyInput {
  const bytes = messageBytes(message);
  return {
    method: "personal_sign",
    to: "",
    valueWei: 0n,
    chainId: 0n,
    data: "0x",
    walletAddress: wallet.address,
    message: {
      content: new TextDecoder().decode(bytes),
      byteLength: BigInt(bytes.length),
    },
  };
}

function allowed(
  state: FakePrivyState,
  wallet: FakeWallet,
  input: { readonly party: FakeParty; readonly policyInput: PolicyInput },
): boolean {
  const { policyInput } = input;
  const references = referencesOf(state);
  return policiesFor(wallet, input.party).every((id) => {
    const policy = state.policies.get(id);
    return (
      policy !== undefined && evaluatePolicy(policy.rules, policyInput, references) === "ALLOW"
    );
  });
}

// Privy updates every aggregation the wallet's own policies and the signer's override policies
// name, once the request is signed.
function recordIn(
  state: FakePrivyState,
  wallet: FakeWallet,
  request: { readonly party: FakeParty; readonly tx: FakeTransaction },
): void {
  const ids = new Set([...wallet.policyIds, ...policiesFor(wallet, request.party)]);
  const policies = [...ids].flatMap((id) => state.policies.get(id) ?? []);
  const aggregations = namedAggregations(policies);
  recordSigned(state, { aggregations, input: policyInputOf(wallet, request.tx) });
}

async function signed(wallet: FakeWallet, tx: FakeTransaction): Promise<string> {
  return privateKeyToAccount(wallet.privateKey).signTransaction({
    type: "eip1559",
    chainId: smallOf(tx.chain_id),
    nonce: smallOf(tx.nonce),
    gas: bigOf(tx.gas_limit),
    maxFeePerGas: bigOf(tx.max_fee_per_gas),
    maxPriorityFeePerGas: bigOf(tx.max_priority_fee_per_gas),
    to: tx.to,
    value: bigOf(tx.value ?? 0),
    data: tx.data ?? "0x",
  });
}

/** Whether the request names an expiry that has passed, or one that is no time. */
export function expired(state: FakePrivyState, headers: PrivyHeaders): boolean {
  const expiry = headers["privy-request-expiry"];
  return (
    expiry !== undefined && !(/^\d+$/.test(expiry) && BigInt(expiry) >= BigInt(state.clock.now()))
  );
}

// The party whose signatures over the request's RFC 8785 payload authorize it, or the refusal.
function partyOf(
  state: FakePrivyState,
  wallet: FakeWallet,
  request: { readonly http: HttpRequest; readonly body: JsonValue },
): FakeParty | HttpResponse {
  const headers = signedHeaders(request.http);
  if (expired(state, headers)) {
    return failure(400, "request_expired", "The request has expired.");
  }
  const signatures = signaturesOf(request.http);
  const payload = authorizationPayload({
    method: "POST",
    url: request.http.url,
    body: request.body,
    headers,
  });
  const party = authorizingParty(state, wallet, { payload, signatures });
  if (party !== undefined) {
    return party;
  }
  return signatures.length === 0
    ? failure(401, "missing_or_empty_authorization_header", "No authorization signature.")
    : failure(401, "zero_correct_authorization_signatures", "No valid authorization signature.");
}

/** One `personal_sign` request to a wallet: the request, its body and the wallet. */
interface MessageAsk {
  readonly http: HttpRequest;
  readonly body: JsonValue;
  readonly wallet: FakeWallet;
}

// A `personal_sign` as Privy answers it: the same authorization, then every policy that binds the
// party must allow the message; the wallet's key signs it as EIP-191 does, and no sum records it.
async function answerPersonalSign(
  state: FakePrivyState,
  ask: MessageAsk,
  message: FakeMessage,
): Promise<HttpResponse> {
  const { wallet } = ask;
  const party = partyOf(state, wallet, ask);
  if ("status" in party) {
    return party;
  }
  if (!allowed(state, wallet, { party, policyInput: messageInputOf(wallet, message) })) {
    return failure(400, "policy_violation", "Policy violation: the request is denied.");
  }
  const raw = { raw: messageBytes(message) };
  const signature = await privateKeyToAccount(wallet.privateKey).signMessage({ message: raw });
  return answer(200, { method: "personal_sign", data: { signature, encoding: "hex" } });
}

/**
 * Answers `POST /v1/wallets/<id>/rpc` with `eth_signTransaction` as Privy does: the body must
 * parse, the expiry must not have passed, the owner or an added signer must have signed the RFC
 * 8785 payload, and every policy that binds that party must allow the transaction, the sums of
 * the aggregations it names included. Then the wallet's own key signs it, and each aggregation its
 * policies name records what the request adds. A `personal_sign` passes the same authorization and
 * its policies' message rules, and records nothing.
 */
export async function answerSignTransaction(
  state: FakePrivyState,
  request: HttpRequest,
  walletId: string,
): Promise<HttpResponse> {
  const wallet = state.wallets.get(walletId);
  if (wallet === undefined) {
    return failure(404, "not_found", "Wallet not found.");
  }
  const json = jsonValueSchema.safeParse(parseJsonText(request.body ?? ""));
  const message = fakeMessageBodySchema.safeParse(json.data);
  if (json.success && message.success) {
    return answerPersonalSign(state, { http: request, body: json.data, wallet }, message.data);
  }
  const tx = fakeSignBodySchema.safeParse(json.data);
  if (!json.success || !tx.success) {
    return failure(400, "invalid_data", "The request body does not match the schema.");
  }
  const party = partyOf(state, wallet, { http: request, body: json.data });
  if ("status" in party) {
    return party;
  }
  if (!allowed(state, wallet, { party, policyInput: policyInputOf(wallet, tx.data) })) {
    return failure(400, "policy_violation", "Policy violation: the request is denied.");
  }
  const raw = await signed(wallet, tx.data);
  recordIn(state, wallet, { party, tx: tx.data });
  return answer(200, {
    method: "eth_signTransaction",
    data: { signed_transaction: raw, encoding: "rlp" },
  });
}
