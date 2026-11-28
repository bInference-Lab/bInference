import { z } from "zod";
import { type ChainRef, chainRefSchema } from "../caip/chain-ref.js";
import { kebabCaseSchema } from "../registry/chain-definition.js";

/**
 * The one message a launch wallet signs to log in to a launchpad's API (decision 0477): the
 * launchpad's exact prefix, then the nonce its API gave, 1 to `nonceMostBytes` bytes, each one of
 * `nonceCharacters`. A chain's data in the registry names it, so no plugin can widen it.
 */
export interface SignInTemplate {
  /** The launchpad, by its venue id. */
  readonly venue: string;
  /** The text every sign-in starts with, in printable ASCII. */
  readonly prefix: string;
  /** Every character a nonce may hold, in printable ASCII with no space, each once. */
  readonly nonceCharacters: string;
  /** The most bytes a nonce holds. */
  readonly nonceMostBytes: number;
}

/** A {@link SignInTemplate} with the chain whose launchpad it logs in to, as settings carry it. */
export interface ChainSignIn extends SignInTemplate {
  readonly chain: ChainRef;
}

/** A {@link ChainSignIn} as JSON carries it. */
export interface ChainSignInWire extends SignInTemplate {
  readonly chain: string;
}

const encoder = new TextEncoder();

const templateShape = {
  venue: kebabCaseSchema,
  prefix: z.string().regex(/^[\x20-\x7e]{1,64}$/),
  nonceCharacters: z
    .string()
    .regex(/^[\x21-\x7e]{1,94}$/)
    .refine((text) => new Set(text).size === text.length),
  nonceMostBytes: z.int().min(1).max(64),
};

/** Parses a {@link SignInTemplate}. */
export const signInTemplateSchema: z.ZodType<SignInTemplate, SignInTemplate> =
  z.strictObject(templateShape);

/** Decodes a {@link ChainSignIn} from JSON, and encodes it back with `z.encode`. */
export const chainSignInSchema: z.ZodType<ChainSignIn, ChainSignInWire> = z.strictObject({
  ...templateShape,
  chain: chainRefSchema,
});

/** The most bytes a sign-in of the template takes: its prefix's and the most a nonce holds. */
export function signInMostBytes(template: SignInTemplate): number {
  return encoder.encode(template.prefix).length + template.nonceMostBytes;
}

/**
 * Whether a message is a sign-in of the template, compared as UTF-8 bytes: the prefix's bytes,
 * then 1 to `nonceMostBytes` bytes, each the byte of an allowed character, and nothing after. A
 * letter that only looks like an allowed one has other bytes, so it never fits.
 */
export function fitsSignInTemplate(template: SignInTemplate, message: string): boolean {
  const bytes = encoder.encode(message);
  const prefix = encoder.encode(template.prefix);
  const allowed = new Set(encoder.encode(template.nonceCharacters));
  const nonce = bytes.subarray(prefix.length);
  return (
    prefix.every((byte, at) => bytes[at] === byte) &&
    nonce.length >= 1 &&
    nonce.length <= template.nonceMostBytes &&
    nonce.every((byte) => allowed.has(byte))
  );
}
