import type { PrivyRequest } from "@binference/chain";
import { BinferenceError, err, ok, type Result } from "@binference/core";
import type { PrivyClient } from "@privy-io/node";
import type { SignMessageRequest, SignTransactionRequest } from "./privy-api.js";
import { callPrivy, privyFault, statusFault } from "./privy-call.js";
import type { PrivySettings } from "./privy-client.js";
import { readPayload } from "./privy-payload.schema.js";
import { readPersonalSignature, readSignedTransaction, refusalOf } from "./privy-wire.schema.js";

// A signing request expires five minutes after it is made, so a captured signature stops working.
const expiryMs = 5 * 60_000;

// Never leaves this file: a refusal of the signer stops the SDK before it sends anything.
const signerRefused = "custody.signer_refused";

/** Who authorizes a signing request: the exact request the SDK built, signed or refused. */
type Authorize = (request: PrivyRequest, signal: AbortSignal) => Promise<Result<string, "refused">>;

/** The SDK's options of one signing request: the sign function and its expiry. */
interface SigningContext {
  readonly authorization_context: {
    readonly sign_fns: [(payload: Uint8Array) => Promise<string>];
  };
  readonly request_expiry: number;
}

/** One signing call: its wallet, who authorizes it, how the SDK sends it and how its answer reads. */
interface Signing<A> {
  readonly wallet: string;
  readonly authorize: Authorize;
  readonly send: (client: PrivyClient, context: SigningContext) => Promise<A>;
  readonly read: (answer: A) => string | undefined;
}

async function authorized(
  payload: Uint8Array,
  authorize: Authorize,
  signal: AbortSignal,
): Promise<string> {
  const privyRequest = readPayload(payload);
  if (privyRequest === undefined) {
    throw new BinferenceError({
      code: "custody.payload_unreadable",
      message: "The SDK asked to sign a payload that is no canonical Privy request.",
    });
  }
  const answer = await authorize(privyRequest, signal);
  if (!answer.ok) {
    throw new BinferenceError({ code: signerRefused, message: "The signer refused." });
  }
  return answer.value;
}

function signCall<A>(settings: PrivySettings, signing: Signing<A>) {
  return {
    kind: "sign" as const,
    path: `/v1/wallets/${signing.wallet}/rpc`,
    run: async (client: PrivyClient, signal: AbortSignal) =>
      signing.send(client, {
        authorization_context: {
          sign_fns: [async (payload) => authorized(payload, signing.authorize, signal)],
        },
        request_expiry: settings.clock.now() + expiryMs,
      }),
  };
}

async function signedOutcome<A>(
  settings: PrivySettings,
  signing: Signing<A>,
  signal: AbortSignal,
): Promise<Awaited<ReturnType<typeof callPrivy<A>>> | "refused"> {
  try {
    return await callPrivy(settings, signCall(settings, signing), signal);
  } catch (error) {
    if (error instanceof BinferenceError && error.code === signerRefused) {
      return "refused";
    }
    throw error;
  }
}

// Sends one signing request, once: the signer authorizes the exact request the SDK built, and
// Privy's refusals become outcomes.
async function signOnce<A>(
  settings: PrivySettings,
  signing: Signing<A>,
  signal: AbortSignal,
): Promise<Result<string, "refused" | "unknown_wallet">> {
  const call = signCall(settings, signing);
  const outcome = await signedOutcome(settings, signing, signal);
  if (outcome === "refused") {
    return err("refused");
  }
  if (outcome.ok) {
    const signed = signing.read(outcome.value);
    if (signed === undefined) {
      throw privyFault("custody.privy_malformed", call);
    }
    return ok(signed);
  }
  const refusal = refusalOf(outcome.code);
  if (refusal === "policy" || refusal === "authorization") {
    return err("refused");
  }
  if (refusal === "expired") {
    throw privyFault("custody.request_expired", call, outcome);
  }
  return outcome.status === 404
    ? err("unknown_wallet")
    : Promise.reject(statusFault(call, outcome));
}

/**
 * Asks Privy to sign one transaction, once, as `PrivyApi.signTransaction` describes: the signer
 * authorizes the exact request the SDK built, and Privy's refusals become outcomes.
 */
export async function signWith(
  settings: PrivySettings,
  request: SignTransactionRequest,
  signal: AbortSignal,
): Promise<Result<string, "refused" | "unknown_wallet">> {
  const { wallet, authorize, transaction } = request;
  return signOnce(
    settings,
    {
      wallet,
      authorize,
      send: async (client, context) =>
        client
          .wallets()
          .ethereum()
          .signTransaction(wallet, { params: { transaction }, ...context }),
      read: readSignedTransaction,
    },
    signal,
  );
}

/**
 * Asks Privy to sign one personal message in UTF-8, once, as `PrivyApi.signMessage` describes:
 * the SDK sends it as `personal_sign`, the signer authorizes that exact request, and Privy's
 * refusals become outcomes. The SDK sends a message that starts with `0x` as hex, so such a
 * message is refused before anything is sent.
 */
export async function signMessageWith(
  settings: PrivySettings,
  request: SignMessageRequest,
  signal: AbortSignal,
): Promise<Result<string, "refused" | "unknown_wallet">> {
  const { wallet, authorize, message } = request;
  if (message.startsWith("0x")) {
    return err("refused");
  }
  return signOnce(
    settings,
    {
      wallet,
      authorize,
      send: async (client, context) =>
        client
          .wallets()
          .ethereum()
          .signMessage(wallet, { message, ...context }),
      read: readPersonalSignature,
    },
    signal,
  );
}
