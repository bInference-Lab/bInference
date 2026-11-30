import {
  type Amount,
  type AmountWire,
  amountSchema,
  type AssetRef,
  assetRefSchema,
  launchOptionTypes,
} from "@binference/chain";
import { decimalStringSchema, type JsonValue } from "@binference/core";
import { z } from "zod";
import { epochMsSchema } from "../records/record-fields.js";
import { type Sha256Hex, sha256HexSchema } from "../records/sha256-hex.js";
import type { LaunchSetting } from "../venues/launch-settings.schema.js";
import { type DocumentCodec, documentCodec } from "./intent-documents.schema.js";

/**
 * The owner's picture of a launch: its type, its size in bytes, the SHA-256 of its bytes, and its
 * width and height in pixels when its header tells them.
 */
export interface LaunchImage {
  readonly contentType: "image/png" | "image/jpeg" | "image/webp";
  readonly bytes: number;
  readonly sha256: Sha256Hex;
  readonly width?: number;
  readonly height?: number;
}

/** A launch's first buy: what it spends, what the quote said it gets, and the least it accepts. */
interface LaunchFirstBuy {
  readonly spend: Amount;
  /** In base units of the new token. */
  readonly expectedOut: bigint;
  /** In base units of the new token: the expected output less the slippage the policy allowed. */
  readonly minOut: bigint;
  /**
   * The create call carries no minimum for the first buy, as its launcher declares (decision
   * 0270): the simulation before the card holds it to `minOut`, and the card says so.
   */
  readonly isUnbound?: true;
  /**
   * The owner's dollar value of the first buy, in micro-dollars, which the caps counted as
   * binference had no USD price for the pair (decision 0478); absent when binference priced it.
   */
  readonly ownerUsdMicros?: bigint;
}

/**
 * What a token launch's card confirms (decision 0235): every setting the launch runs with, the
 * launchpad's own settings with their defaults filled, the token its create call makes, the
 * launch fee, the first buy, the uploaded picture's digest and the metadata address its create
 * call names, and the pin the engine waits for (decision 0234). A launch keeps it in its `quote`
 * column, so the card's terms hash binds every setting the card shows.
 */
export interface TokenLaunchQuote {
  readonly venue: string;
  readonly settings: readonly LaunchSetting[];
  readonly token: AssetRef;
  readonly tokenDecimals: number;
  /** The launchpad's fee, in the chain's coin. */
  readonly fee: Amount;
  readonly firstBuy?: LaunchFirstBuy;
  /**
   * The owner's picture: uploaded, or written into the create call (decision 0279); absent for a
   * launchpad that takes a picture link (decision 0276).
   */
  readonly image?: LaunchImage;
  /** The metadata address of the upload; absent with no upload. */
  readonly metadataUri?: string;
  /**
   * The launchpad's handle of the pin, which the engine gives back when it asks for it; absent
   * with no upload, which waits for no pin.
   */
  readonly pin?: JsonValue;
  /**
   * When the pin wait ends: a launch with no pin reported by then ends `pin_timeout`. With no
   * upload, the time of the quote.
   */
  readonly pinWaitUntilMs: number;
  readonly quotedAtMs: number;
  /** The launchpad's own warnings, by name, which its card shows (decision 0281); absent, none. */
  readonly warnings?: readonly string[];
  /**
   * When the create call its launchpad's API signed lapses, in epoch milliseconds: its card closes
   * 20 seconds before (decision 0479); absent for a call that never lapses.
   */
  readonly lapsesAtMs?: number;
}

/** A {@link TokenLaunchQuote} as JSON carries it. */
interface TokenLaunchQuoteWire {
  readonly venue: string;
  readonly settings: readonly LaunchSetting[];
  readonly token: string;
  readonly tokenDecimals: number;
  readonly fee: AmountWire;
  readonly firstBuy?: {
    readonly spend: AmountWire;
    readonly expectedOut: string;
    readonly minOut: string;
    readonly isUnbound?: true;
    readonly ownerUsdMicros?: string;
  };
  readonly image?: {
    readonly contentType: string;
    readonly bytes: number;
    readonly sha256: string;
    readonly width?: number;
    readonly height?: number;
  };
  readonly metadataUri?: string;
  readonly pin?: JsonValue;
  readonly pinWaitUntilMs: number;
  readonly quotedAtMs: number;
  readonly warnings?: readonly string[];
  readonly lapsesAtMs?: number;
}

const settingSchema: z.ZodType<LaunchSetting, LaunchSetting> = z.strictObject({
  name: z.string(),
  type: z.enum(launchOptionTypes),
  value: z.union([z.number(), z.boolean(), z.string()]),
  label: z.string().exactOptional(),
});

const tokenLaunchQuoteSchema: z.ZodType<TokenLaunchQuote, TokenLaunchQuoteWire> = z.strictObject({
  venue: z.string(),
  settings: z.array(settingSchema),
  token: assetRefSchema,
  tokenDecimals: z.int().min(0).max(36),
  fee: amountSchema,
  firstBuy: z
    .strictObject({
      spend: amountSchema,
      expectedOut: decimalStringSchema,
      minOut: decimalStringSchema,
      isUnbound: z.literal(true).exactOptional(),
      ownerUsdMicros: decimalStringSchema.exactOptional(),
    })
    .exactOptional(),
  image: z
    .strictObject({
      contentType: z.enum(["image/png", "image/jpeg", "image/webp"]),
      bytes: z.int().positive(),
      sha256: sha256HexSchema,
      width: z.int().positive().exactOptional(),
      height: z.int().positive().exactOptional(),
    })
    .exactOptional(),
  metadataUri: z.string().min(1).exactOptional(),
  pin: z.json().exactOptional(),
  pinWaitUntilMs: epochMsSchema,
  quotedAtMs: epochMsSchema,
  warnings: z.array(z.string().min(1)).min(1).exactOptional(),
  lapsesAtMs: epochMsSchema.exactOptional(),
});

/** A token launch's quote, in the `quote` column of its `launchToken` intent. */
export const tokenLaunchQuoteDocument: DocumentCodec<TokenLaunchQuote> = documentCodec(
  "launch quote",
  tokenLaunchQuoteSchema,
);
