import type { JsonValue } from "@binference/plugin-sdk";
import { z } from "zod";

/** The envelope of every four.meme API answer: `code` 0 for success, else a refusal. */
export interface ApiEnvelope {
  readonly code: number | string;
  readonly msg?: string;
  readonly data?: JsonValue;
}

const apiEnvelopeSchema: z.ZodType<ApiEnvelope> = z.looseObject({
  code: z.union([z.number(), z.string()]),
  msg: z.string().exactOptional(),
  data: z.json().exactOptional(),
});

/** Reads an answer's body as its envelope; a body that is no JSON envelope is undefined. */
export function envelopeOf(body: string): ApiEnvelope | undefined {
  try {
    const read = apiEnvelopeSchema.safeParse(JSON.parse(body));
    return read.success ? read.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One raise token of four.meme's public config, by the fields the launcher reads; the published
 * object goes to the create request whole, as four.meme's create guide asks.
 */
export interface RaiseToken {
  readonly symbol: string;
  /** The raise's token, or, for the coin, its wrapped form, as the config names it. */
  readonly symbolAddress: string;
  /** `PUBLISH` while four.meme opens launches against it. */
  readonly status: string;
  readonly totalBAmount: string;
  readonly totalAmount: string;
  readonly saleRate: string;
  readonly decimals: number;
  readonly networkCode: string;
  /** The entry as published, every field kept. */
  readonly published: JsonValue;
}

const raiseFieldsSchema = z.looseObject({
  symbol: z.string().min(1).max(64),
  symbolAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  status: z.string(),
  totalBAmount: z.string().regex(/^\d{1,18}(?:\.\d{1,18})?$/),
  totalAmount: z.string(),
  saleRate: z.string(),
  decimals: z.int(),
  networkCode: z.string(),
});

/**
 * The raise tokens of a public config's `data`, each that reads; an entry outside the shape is
 * left out, so one odd entry never hides the others.
 */
export function raiseTokensOf(data: JsonValue | undefined): readonly RaiseToken[] {
  const entries = z.array(z.json()).safeParse(data);
  if (!entries.success) {
    return [];
  }
  return entries.data.flatMap((published) => {
    const read = raiseFieldsSchema.safeParse(published);
    return read.success ? [{ ...read.data, published }] : [];
  });
}

/** What four.meme's create API signed for a launch. */
export interface SignedCreate {
  /** four.meme's id of the create request, which the arguments carry too. */
  readonly tokenId: number;
  /** When it signed, in seconds. */
  readonly serverTime: number;
  readonly createArg: `0x${string}`;
  readonly signature: `0x${string}`;
}

/** A hex field of four.meme's answers: `0x` and whole bytes. */
export const hexSchema: z.ZodType<`0x${string}`> = z.custom<`0x${string}`>(
  (value) => typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})+$/.test(value),
  { message: "A hex field is 0x and whole bytes." },
);

/** Reads a create answer's `data`; other fields are kept out. */
export const signedCreateSchema: z.ZodType<SignedCreate> = z.looseObject({
  tokenId: z.int().positive(),
  serverTime: z.int().positive(),
  createArg: hexSchema,
  signature: hexSchema,
});

/** A text answer's `data`: a nonce, an access token, or the address of an uploaded picture. */
export const textDataSchema: z.ZodType<string> = z.string().min(1).max(2_048);
