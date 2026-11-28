import { generateKeyPairSync, sign } from "node:crypto";
import {
  type AuthorizeInput,
  authorizationPayload,
  type SignerProcess,
  type SignerRefusal,
} from "@binference/chain";
import type { SignInAuthorizeInput } from "@binference/chain/sign-in";
import { err, ok } from "@binference/core";

/**
 * A signer for tests: it holds a real P-256 agent key and signs Privy's payload of every request
 * and sign-in it is asked, as the signer process does once its hard rules pass. It checks no hard
 * rule, so a check through it sees what Privy alone allows.
 */
export interface FakeSignerProcess extends SignerProcess {
  /** The last 1,000 requests it was asked to authorize, oldest first. */
  requests(): readonly AuthorizeInput[];
  /** The last 1,000 sign-ins it was asked to authorize, oldest first. */
  signIns(): readonly SignInAuthorizeInput[];
  /** Refuses every later request with this reason, as a failed hard rule does. */
  refuseFromNow(reason: SignerRefusal): void;
}

const maxKept = 1_000;

/** Creates a {@link FakeSignerProcess} with a new P-256 key. */
export function createFakeSignerProcess(): FakeSignerProcess {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicText = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const asked: AuthorizeInput[] = [];
  const signIns: SignInAuthorizeInput[] = [];
  let refusal: SignerRefusal | undefined;
  const answer = (request: AuthorizeInput["request"]) => {
    if (refusal !== undefined) {
      return err(refusal);
    }
    const payload = authorizationPayload(request);
    return ok(sign("sha256", payload, privateKey).toString("base64"));
  };
  return {
    async publicKey(options) {
      options.signal.throwIfAborted();
      return Promise.resolve(publicText);
    },
    async authorize(input, options) {
      options.signal.throwIfAborted();
      asked.push(input);
      if (asked.length > maxKept) {
        asked.shift();
      }
      return Promise.resolve(answer(input.request));
    },
    async authorizeSignIn(input, options) {
      options.signal.throwIfAborted();
      signIns.push(input);
      if (signIns.length > maxKept) {
        signIns.shift();
      }
      return Promise.resolve(answer(input.request));
    },
    requests: () => [...asked],
    signIns: () => [...signIns],
    refuseFromNow: (reason) => {
      refusal = reason;
    },
  };
}
