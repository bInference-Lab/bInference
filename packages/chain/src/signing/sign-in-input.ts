import { type Id, idSchema } from "@binference/core";
import { z } from "zod";
import { kebabCaseSchema } from "../registry/chain-definition.js";
import { type SignerWallet, signerWalletSchema, type SignerWalletWire } from "./authorize-input.js";
import { type PrivyRequest, privyRequestSchema } from "./privy-request.js";

/**
 * The signer's `authorizeSignIn` request (keys spec, section 5.2, rule 4; decision 0477): the
 * Privy `personal_sign` request custody built for a launchpad's sign-in, the launch wallet it
 * signs for, the token launch whose upload logs in and the launchpad, by its venue id, whose
 * template on the wallet's chain the message must fit.
 */
export interface SignInAuthorizeInput {
  readonly wallet: SignerWallet;
  readonly request: PrivyRequest;
  readonly intent: Id<"int">;
  readonly launchpad: string;
}

/** A {@link SignInAuthorizeInput} as JSON carries it. */
export interface SignInAuthorizeInputWire {
  readonly wallet: SignerWalletWire;
  readonly request: PrivyRequest;
  readonly intent: string;
  readonly launchpad: string;
}

/** Decodes a {@link SignInAuthorizeInput} from JSON, and encodes it back with `z.encode`. */
export const signInAuthorizeInputSchema: z.ZodType<SignInAuthorizeInput, SignInAuthorizeInputWire> =
  z.strictObject({
    wallet: signerWalletSchema,
    request: privyRequestSchema,
    intent: idSchema("int"),
    launchpad: kebabCaseSchema,
  });
