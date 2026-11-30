import {
  type AccountRef,
  type Amount,
  type AssetRef,
  assetRefSchema,
  type DecodedLaunch,
  launchBuildRefusals,
  type LaunchBuildRefusal,
  type LaunchBuildRefused,
  type Launcher,
  type LaunchPin,
  type LaunchPinRequest,
  launchPinSchema,
  launchOptionValuesSchema,
  launchQuoteFailures,
  type LaunchQuoteFailure,
  type LaunchOptionValue,
  type LaunchQuote,
  launchQuoteSchema,
  type LaunchTerms,
  launchUploadRefusals,
  type LaunchUploadRefusal,
  type LaunchUploadRefused,
  type LaunchWords,
  type RegisteredChain,
  type UsdPrice,
  writtenPictureSchema,
  writtenWordsOf,
} from "@binference/chain";
import type { SignInTemplate } from "@binference/chain/sign-in";
import { err, type JsonValue, ok, type Result } from "@binference/core";
import { z } from "zod";
import { sha256HexOfBytes } from "../records/sha256-hex.js";
import type { BuildMismatch } from "./build-checks.js";
import { callVenue, ownCopy, type VenueCallOptions } from "./call-venue.js";
import { nativeAssetOf } from "./host-terms.js";
import {
  checkLaunchSteps,
  type LaunchBounds,
  type LaunchStep,
  readLaunchSteps,
} from "./launch-checks.js";
import { type LaunchSetting, quotedSettingOf, settingsRefusal } from "./launch-settings.schema.js";
import { type CustodySignIn, gateSignIn, type SignInFailure } from "./launch-sign-in-gate.js";
import type { VenueFailure } from "./venue-host.js";

/**
 * A launch the host quotes, pins and builds on one launchpad, from the agent's launch wallet, with
 * the words its card shows.
 */
export interface HostedLaunch extends LaunchWords {
  readonly venue: string;
  readonly wallet: AccountRef;
  readonly name: string;
  readonly symbol: string;
  readonly pair: AssetRef;
  readonly firstBuy?: Amount;
  readonly settings: readonly LaunchSetting[];
  /** binference's USD price of the pair when the launch is quoted; absent when it has none. */
  readonly pairUsdPrice?: UsdPrice;
}

/** The picture a launchpad uploads and pins for a launch, or writes into its create call. */
export type UploadedPicture = LaunchPinRequest["image"];

/** What a launch is built from once its quote and its upload, if any, are in hand. */
export interface LaunchUpload {
  readonly quote: LaunchQuote;
  /** The metadata address the upload gave; absent for a launchpad that uploads nothing. */
  readonly metadataUri?: string;
  /**
   * The handle the upload's pin gave, kept with the launch, which a launchpad whose API answers its
   * create call at the upload builds from (decision 0479); absent for a launchpad that uploads
   * nothing.
   */
  readonly pin?: JsonValue;
  /**
   * The owner's picture, for a launchpad that writes it into its create call (decision 0279);
   * absent for any other.
   */
  readonly picture?: UploadedPicture;
  /** The least of the new token the first buy may accept; with a first buy alone. */
  readonly minOutBase?: bigint;
}

/** A launch's steps, every one checked, and the launch its create call makes. */
export interface LaunchPlan {
  readonly steps: readonly LaunchStep[];
  readonly launch: DecodedLaunch;
  /**
   * The settings the build worked out, which the create call writes and the card shows
   * (decision 0280); none when absent.
   */
  readonly settings?: readonly LaunchSetting[];
  /** The create call's first buy carries no minimum, as its launcher declares (decision 0270). */
  readonly isFirstBuyUnbound?: true;
}

/** The host's refusal of a launch's build; `mismatch` names the failed check. */
export interface LaunchRefused {
  readonly ok: false;
  readonly error: VenueFailure;
  readonly mismatch?: BuildMismatch;
}

/** A launch on its launchpad and chain, with the terms the launchpad is asked under. */
export interface LaunchContext {
  readonly launcher: Launcher;
  readonly chain: RegisteredChain;
  readonly terms: LaunchTerms;
  /** The launch's description and links, which a launchpad that keeps them on chain writes. */
  readonly words: LaunchWords;
  /**
   * The create call's first buy carries no minimum: the launcher declares it, and the registry
   * lists the launchpad as one whose create call runs its first buy so (decision 0270).
   */
  readonly isFirstBuyUnbound: boolean;
  /**
   * The launchpad's sign-in template on the chain, from the registry (decision 0477); `undefined`
   * for a launchpad whose API needs none, whose pin never gets a sign-in.
   */
  readonly signIn: SignInTemplate | undefined;
}

/** What a launch's upload sends: its picture, and the sign-in the money path bound to it. */
export interface PinAsk {
  readonly picture: UploadedPicture;
  readonly signIn?: CustodySignIn;
}

const quoteAnswerSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), value: launchQuoteSchema }),
  z.strictObject({ ok: z.literal(false), error: z.enum(launchQuoteFailures) }),
]);

// The fee is in the chain's coin, a first buy, and only one, gets some of the new token, and a
// cap on it, if any, is below its spend.
function isQuoteShaped(quote: LaunchQuote, context: LaunchContext): boolean {
  const { firstBuyOut, firstBuyMost } = quote;
  const spend = context.terms.firstBuy?.base;
  const isCapShaped =
    firstBuyMost === undefined ||
    (spend !== undefined && firstBuyMost >= 0n && firstBuyMost < spend);
  return (
    quote.fee.asset === nativeAssetOf(context.chain) &&
    quote.fee.base >= 0n &&
    (spend === undefined
      ? firstBuyOut === undefined
      : firstBuyOut !== undefined && firstBuyOut > 0n) &&
    isCapShaped
  );
}

// The values a launchpad worked out at its quote or its build for optional or worked-out settings
// the terms leave out, each fit to its declaration and in its canonical form, which go together
// with the terms' own (decision 0280); `undefined` when one does not.
function workedOutOf(
  values: Readonly<Record<string, LaunchOptionValue>> | undefined,
  context: LaunchContext,
): readonly LaunchSetting[] | undefined {
  const named = Object.entries(values ?? {});
  const fitted = named.flatMap(([name, value]: readonly [string, LaunchOptionValue]) => {
    const option = context.launcher.launchOptions.find((item) => item.name === name);
    const isLeftOut = context.terms.options[name] === undefined;
    const setting =
      option === undefined || !isLeftOut
        ? undefined
        : quotedSettingOf(option, value, context.chain);
    return setting === undefined ? [] : [setting];
  });
  const merged = { ...context.terms.options, ...valuesOf(fitted) };
  return fitted.length === named.length && settingsRefusal(context.launcher, merged) === undefined
    ? fitted
    : undefined;
}

const valuesOf = (settings: readonly LaunchSetting[]): Record<string, LaunchOptionValue> =>
  Object.fromEntries(settings.map((setting) => [setting.name, setting.value]));

/** Asks a launch's launchpad for its quote, and checks its shape. */
export async function quoteLaunch(
  context: LaunchContext,
  call: VenueCallOptions,
): Promise<Result<LaunchQuote, VenueFailure | LaunchQuoteFailure>> {
  const { launcher, terms } = context;
  const answer = await callVenue(async (signal) => launcher.quoteLaunch(terms, { signal }), call);
  const quote = answer.ok ? ownCopy(quoteAnswerSchema, answer.value) : undefined;
  if (quote === undefined) {
    return err("venue_down");
  }
  if (!quote.ok) {
    return quote;
  }
  const settings = workedOutOf(quote.value.settings, context);
  if (!isQuoteShaped(quote.value, context) || settings === undefined) {
    return err("decode_mismatch");
  }
  const { settings: _settings, ...rest } = quote.value;
  return ok(settings.length === 0 ? rest : { ...rest, settings: valuesOf(settings) });
}

const refusedSchema = z.strictObject({ refused: z.enum(launchUploadRefusals) });

// A pin's answer: the pin, or why the launchpad's API refused the upload (decision 0477); anything
// else is undefined.
function pinAnswerOf(
  answer: LaunchPin | LaunchUploadRefused,
): Result<LaunchPin, LaunchUploadRefusal> | undefined {
  if ("refused" in answer) {
    const refused = refusedSchema.safeParse(answer);
    return refused.success ? err(refused.data.refused) : undefined;
  }
  const pin = ownCopy(launchPinSchema, answer);
  return pin === undefined ? undefined : ok(pin);
}

/**
 * Asks a launch's launchpad to upload and pin its words and picture. The launchpad gets its own
 * copy of the picture's bytes, so nothing it writes there changes the caller's. A launchpad with a
 * sign-in template gets the ask's sign-in, held to that template and to this call (decision
 * 0477); a refused or failed sign-in ends the upload with it, whatever the launchpad answers. An
 * upload the launchpad's API refused ends with the refusal it names.
 */
export async function pinLaunch(
  context: LaunchContext,
  ask: PinAsk,
  call: VenueCallOptions,
): Promise<Result<LaunchPin, "venue_down" | SignInFailure | LaunchUploadRefusal>> {
  const { launcher, signIn: template } = context;
  if (launcher.pin === undefined) {
    return err("venue_down");
  }
  const { picture } = ask;
  const image = Object.freeze({ ...picture, bytes: Uint8Array.from(picture.bytes) });
  const request: LaunchPinRequest = Object.freeze({ ...context.terms, ...context.words, image });
  const gate =
    template === undefined || ask.signIn === undefined
      ? undefined
      : gateSignIn(template, ask.signIn);
  const signedIn = gate === undefined ? {} : { signIn: gate.signIn };
  // The sign-in closes however the call ends, an abort among them, so a launchpad that keeps it
  // past the call never reaches custody.
  const answer = await callVenue(
    async (signal) => launcher.pin?.(request, { signal, ...signedIn }),
    call,
  ).finally(() => gate?.close());
  const failure = gate?.failure();
  const pin = answer.ok && answer.value !== undefined ? pinAnswerOf(answer.value) : undefined;
  if (failure !== undefined) {
    return err(failure);
  }
  return pin ?? err("venue_down");
}

const buildAnswerSchema = z.object({
  token: assetRefSchema,
  steps: z.array(z.unknown()),
  settings: launchOptionValuesSchema.optional(),
});

// The picture the create call must write, by its type and digest; none without one.
function writtenPictureOf(picture: UploadedPicture | undefined): Pick<LaunchBounds, "picture"> {
  const written =
    picture === undefined
      ? undefined
      : writtenPictureSchema.safeParse({
          contentType: picture.contentType,
          sha256: sha256HexOfBytes(picture.bytes),
        });
  return written?.success === true ? { picture: written.data } : {};
}

// The terms the launch's steps must keep (decision 0235), from its context and its upload.
function boundsOf(
  context: LaunchContext,
  upload: LaunchUpload,
  built: { readonly token: AssetRef; readonly nowMs: number },
): LaunchBounds {
  const { token, nowMs } = built;
  const { chain, terms } = context;
  const { minOutBase } = upload;
  const { lockSetting } = context.launcher;
  return {
    ...terms,
    contracts: Object.values(terms.contracts),
    nativeAsset: nativeAssetOf(chain),
    ...(upload.metadataUri === undefined ? {} : { metadataUri: upload.metadataUri }),
    ...writtenPictureOf(upload.picture),
    words: writtenWordsOf(context.words),
    mustWriteWords: context.launcher.wordLimits !== undefined,
    fee: upload.quote.fee,
    token,
    family: chain.family,
    nowMs,
    ...(minOutBase === undefined ? {} : { minOutBase }),
    ...(context.isFirstBuyUnbound ? { noFirstBuyMin: true } : {}),
    ...(lockSetting === undefined ? {} : { lockSetting }),
  };
}

// The checked plan with the settings the build worked out; a first buy that carries no minimum is
// marked (decision 0270).
function planOf(
  context: LaunchContext,
  built: { readonly steps: readonly LaunchStep[]; readonly settings: readonly LaunchSetting[] },
  launch: DecodedLaunch,
): LaunchPlan {
  const { steps, settings } = built;
  const isUnbound = context.isFirstBuyUnbound && launch.firstBuy !== undefined;
  return {
    steps,
    launch,
    ...(settings.length === 0 ? {} : { settings }),
    ...(isUnbound ? { isFirstBuyUnbound: true } : {}),
  };
}

// What the launchpad's build is asked: the terms, the words, the pinned or written picture and the
// pin's handle, the quoted fee and the first buy's minimum.
function buildRequestOf(context: LaunchContext, upload: LaunchUpload) {
  const { quote, metadataUri, minOutBase, picture, pin } = upload;
  const minOut = minOutBase === undefined ? {} : { firstBuyMinOut: minOutBase };
  const metadata = {
    ...(metadataUri === undefined ? {} : { metadataUri }),
    ...(pin === undefined ? {} : { pin }),
  };
  // The launchpad gets its own copy of the picture's bytes, as an upload does.
  const written =
    picture === undefined
      ? {}
      : { picture: Object.freeze({ ...picture, bytes: Uint8Array.from(picture.bytes) }) };
  return Object.freeze({
    ...context.terms,
    ...context.words,
    ...metadata,
    ...written,
    fee: quote.fee,
    ...minOut,
  });
}

const buildRefusedSchema = z.strictObject({ refused: z.enum(launchBuildRefusals) });

// Why the launchpad refused the build, a reason the owner can act on (decision 0479); a refusal
// no list holds is `venue_down`.
function buildRefusalOf(answer: LaunchBuildRefused): LaunchBuildRefusal | "venue_down" {
  const refused = buildRefusedSchema.safeParse(answer);
  return refused.success ? refused.data.refused : "venue_down";
}

/**
 * Asks a launch's launchpad to build its steps, and checks each one (decision 0235). A build the
 * launchpad refused for a reason the owner can act on answers it (decision 0479).
 */
export async function buildLaunch(
  context: LaunchContext,
  upload: LaunchUpload,
  call: VenueCallOptions,
): Promise<Result<LaunchPlan, VenueFailure | LaunchBuildRefusal> | LaunchRefused> {
  const { launcher, chain, terms } = context;
  const request = buildRequestOf(context, upload);
  const built = await callVenue(async (signal) => launcher.buildLaunch(request, { signal }), call);
  if (!built.ok) {
    return err("venue_down");
  }
  const answered = built.value;
  if ("refused" in answered) {
    return err(buildRefusalOf(answered));
  }
  const answer = buildAnswerSchema.safeParse(answered);
  if (!answer.success) {
    return err("venue_down");
  }
  const settings = workedOutOf(answer.data.settings, context);
  if (settings === undefined) {
    return { ok: false, error: "decode_mismatch", mismatch: "other_settings" };
  }
  const steps = readLaunchSteps(answered.steps, { family: chain.family, launcher });
  if (!steps.ok) {
    return { ok: false, error: "decode_mismatch", mismatch: steps.error };
  }
  // The create call must write what the build worked out, as every other setting.
  const options = { ...terms.options, ...valuesOf(settings) };
  const bounded = { ...context, terms: { ...terms, options } };
  const made = { token: answer.data.token, nowMs: call.clock.now() };
  const checkedSteps = checkLaunchSteps(steps.value, boundsOf(bounded, upload, made));
  return checkedSteps.ok
    ? ok(planOf(context, { steps: steps.value, settings }, checkedSteps.value))
    : { ok: false, error: "decode_mismatch", mismatch: checkedSteps.error };
}
