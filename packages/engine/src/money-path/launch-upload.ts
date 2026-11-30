import { assetRefParts, type LaunchUploadRefusal } from "@binference/chain";
import type { Id, JsonValue, Result } from "@binference/core";
import { err, ok } from "@binference/core";
import type { QuoteFailure } from "../intents/intent-reason.js";
import type { LaunchImage, TokenLaunchQuote } from "../intents/token-launch-quote.js";
import type { HostedLaunch, LaunchUpload } from "../venues/launch-calls.js";
import type { SignInFailure } from "../venues/launch-sign-in-gate.js";
import { launchImageOf } from "./launch-image.js";
import type { LaunchRun } from "./launch-run.js";
import { launchSignInFor } from "./launch-sign-in.js";
import { hostedLaunchOf, type LaunchPathOptions } from "./resolve-launch.js";

/** A launch's picture as the engine read it: its bytes and what the quote keeps of it. */
export interface ReadPicture {
  readonly bytes: Readonly<Uint8Array>;
  readonly image: LaunchImage;
}

/** What an upload gave a launch: its picture, the metadata address and the pin to wait for. */
interface PictureUpload {
  readonly image: LaunchImage;
  readonly metadataUri: string;
  readonly pin: JsonValue;
}

/**
 * The launch's picture, read once from the upload the request names: only an upload the
 * proposer's own credential made counts (decision 0236), and only a picture of a type and size a
 * launch takes. Anything else is `undefined`.
 */
export async function readOwnPicture(
  options: Pick<LaunchPathOptions, "launch">,
  asked: { readonly upload: string; readonly credential: string | undefined },
  signal: AbortSignal,
): Promise<ReadPicture | undefined> {
  const { images } = options.launch;
  const { upload, credential } = asked;
  const isOwn = credential !== undefined && images?.holderOf(upload) === credential;
  const read = images === undefined || !isOwn ? undefined : await images.read(upload, { signal });
  const image = read?.ok === true ? launchImageOf(read.value) : undefined;
  return read?.ok === true && image !== undefined ? { bytes: read.value, image } : undefined;
}

/** A launch whose upload begins: the launch as the host takes it, its picture and its ids. */
interface UploadedLaunch {
  readonly hosted: HostedLaunch;
  readonly picture: ReadPicture;
  /** The launch's intent, `checked` while it uploads. */
  readonly intent: Id<"int">;
  /** The launch wallet the launch runs from. */
  readonly wallet: Id<"wal">;
}

/**
 * Has the launchpad upload the launch's words and picture and ask for the pin, without waiting
 * for it (decision 0234), with a sign-in bound to this launch for a launchpad whose API needs the
 * launch wallet to log in (decision 0477). A launchpad that cannot is `venue_down`; a sign-in
 * refused is `sign_in_refused`, one that failed `sign_in_failed`; an upload its API refused is
 * the refusal it names.
 */
async function uploadPicture(
  options: Pick<LaunchPathOptions, "launch" | "custody" | "stored">,
  launch: UploadedLaunch,
  signal: AbortSignal,
): Promise<Result<PictureUpload, "venue_down" | SignInFailure | LaunchUploadRefusal>> {
  const { hosted, picture, intent, wallet } = launch;
  const { image } = picture;
  const sent = { contentType: image.contentType, bytes: picture.bytes };
  const bound = {
    intent,
    wallet,
    launchpad: hosted.venue,
    chain: assetRefParts(hosted.pair).chain,
  };
  const signIn = launchSignInFor(options, bound);
  const pin = await options.launch.host.pin(hosted, sent, { signal, signIn });
  return pin.ok
    ? ok({ image, metadataUri: pin.value.metadataUri, pin: pin.value.pin })
    : err(pin.error);
}

/** What the build gets of the picture, and what the launch's quote keeps of it. */
export interface PictureStep {
  readonly build: Pick<LaunchUpload, "metadataUri" | "picture" | "pin">;
  readonly kept: Pick<TokenLaunchQuote, "image" | "metadataUri" | "pin">;
}

/**
 * The launch's picture step: a launchpad that writes the picture into its create call gets its
 * bytes and uploads nothing (decision 0279); one that uploads gets the metadata address and the pin
 * its upload gave (decision 0234), its sign-in bound to the launch's intent (decision 0477); one
 * that takes a link gets neither (decision 0276).
 */
export async function pictureStepOf(
  run: LaunchRun,
  uploading: { readonly picture: ReadPicture | undefined; readonly intent: Id<"int"> },
): Promise<Result<PictureStep, QuoteFailure>> {
  const { options, resolved, signal } = run;
  const { picture, intent } = uploading;
  if (picture === undefined) {
    return ok({ build: {}, kept: {} });
  }
  const { image, bytes } = picture;
  if (options.launch.host.picturePlace(resolved.request.venue) === "create_call") {
    return ok({ build: { picture: { contentType: image.contentType, bytes } }, kept: { image } });
  }
  const launch = { hosted: hostedLaunchOf(resolved), picture, intent, wallet: resolved.wallet };
  const sent = await uploadPicture(options, launch, signal);
  if (!sent.ok) {
    return sent;
  }
  const { metadataUri, pin } = sent.value;
  return ok({ build: { metadataUri, pin }, kept: sent.value });
}
