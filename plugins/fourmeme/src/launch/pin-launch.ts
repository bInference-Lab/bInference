import {
  BinferenceError,
  err,
  type Http,
  type JsonValue,
  type LaunchPicture,
  type LaunchPin,
  type LaunchPinOptions,
  type LaunchPinRequest,
  type LaunchSignIn,
  type LaunchUploadRefused,
  ok,
  type PinStatus,
  type Result,
} from "@binference/plugin-sdk";
import type { Address } from "viem";
import { z } from "zod";
import {
  hexSchema,
  type RaiseToken,
  type SignedCreate,
  signedCreateSchema,
  textDataSchema,
} from "./api-answers.schema.js";
import { type ApiCall, answerOf, sendApi } from "./fourmeme-api.js";
import { type LaunchParts, placeOf, type PlacedLaunch, walletAddressOf } from "./launch-parts.js";
import { apiTaxInfoOf, fourmemeLabels } from "./launch-settings.js";
import { maxRaisingOf, raiseOf, readRaiseTokens } from "./raise-tokens.js";

// four.meme's sign-in, from its create guide; the chain's data in the registry holds the same
// template, which the host holds every message to (decision 0477).
const signInPrefix = "You are sign in Meme ";

/**
 * The handle of a four.meme upload the host keeps and gives back to the build: the arguments
 * four.meme's API signed, its signature, its request id, when it signed, and the raise its public
 * config published for the pair as it signed, in base units. Never the access token.
 */
export interface FourmemePin {
  readonly createArg: `0x${string}`;
  readonly signature: `0x${string}`;
  readonly requestId: number;
  readonly serverTime: number;
  readonly publishedRaise: string;
}

/** Reads a four.meme pin's handle; any other shape is none four.meme gave. */
export const fourmemePinSchema: z.ZodType<FourmemePin> = z.strictObject({
  createArg: hexSchema,
  signature: hexSchema,
  requestId: z.int().positive(),
  serverTime: z.int().positive(),
  publishedRaise: z.string().regex(/^[1-9][0-9]{0,40}$/),
});

/** One launch's upload: four.meme's API, the launch, the wallet and the signal. */
interface Session {
  readonly http: Http;
  readonly signal: AbortSignal;
  readonly wallet: Address;
  readonly network: string;
}

type Step<T> = Result<T, LaunchUploadRefused["refused"]>;

async function ask<T>(session: Session, call: ApiCall, schema: z.ZodType<T>): Promise<Step<T>> {
  return answerOf(call.step, await sendApi(session.http, call, session.signal), schema);
}

function fault(code: string, message: string): BinferenceError {
  return new BinferenceError({ code: `fourmeme.${code}`, message });
}

// Logs the launch wallet in once: a nonce for its address, the one sign-in the host's capability
// signs, and the access token four.meme gives for it, which never leaves this upload.
async function logIn(session: Session, signIn: LaunchSignIn): Promise<Step<string>> {
  const { wallet, network } = session;
  const nonce = await ask(
    session,
    {
      step: "nonce",
      path: "/private/user/nonce/generate",
      method: "POST",
      json: { accountAddress: wallet, verifyType: "LOGIN", networkCode: network },
    },
    textDataSchema,
  );
  if (!nonce.ok) {
    return nonce;
  }
  const signed = await signIn(`${signInPrefix}${nonce.value}`, { signal: session.signal });
  if (!signed.ok) {
    throw fault("sign_in_refused", "The launch wallet's sign-in to four.meme was refused.");
  }
  const verifyInfo = {
    address: wallet,
    networkCode: network,
    signature: signed.value,
    verifyType: "LOGIN",
  };
  return ask(
    session,
    {
      step: "login",
      path: "/private/user/login/dex",
      method: "POST",
      json: {
        region: "WEB",
        langType: "EN",
        loginIp: "",
        inviteCode: "",
        verifyInfo,
        walletName: "MetaMask",
      },
    },
    textDataSchema,
  );
}

const extensions: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

// The picture as a `multipart/form-data` body, as Node's own form encoder writes it.
async function formOf(image: LaunchPicture): Promise<NonNullable<ApiCall["form"]>> {
  const form = new FormData();
  const name = `image.${extensions[image.contentType] ?? "png"}`;
  form.append("file", new Blob([Uint8Array.from(image.bytes)], { type: image.contentType }), name);
  const encoded = new Response(form);
  const contentType = encoded.headers.get("content-type") ?? "";
  return { bytes: new Uint8Array(await encoded.arrayBuffer()), contentType };
}

// An amount of base units with 18 decimals as four.meme's create request writes it: "0.01".
function decimalOf(base: bigint): string {
  const whole = base / 10n ** 18n;
  const fraction = (base % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return fraction === "" ? whole.toString() : `${whole}.${fraction}`;
}

function linksOf(request: LaunchPinRequest): Readonly<Record<string, string>> {
  const { links } = request;
  return {
    ...(links?.website === undefined ? {} : { webUrl: links.website }),
    ...(links?.x === undefined ? {} : { twitterUrl: links.x }),
    ...(links?.telegram === undefined ? {} : { telegramUrl: links.telegram }),
  };
}

/**
 * The create request four.meme's create guide documents: the launch's words, its picture's address,
 * the raise token as the public config published it with its fixed figures, the label, the first
 * buy, the anti-sniper fee and the tax. The flags the guide leaves undocumented stay off, the pool
 * is PancakeSwap's, its fee the guide's fixed 0.25%.
 */
function createRequestOf(
  request: LaunchPinRequest,
  picture: { readonly imgUrl: string; readonly raise: RaiseToken; readonly launchTime: number },
): JsonValue {
  const { raise } = picture;
  const label = fourmemeLabels[String(request.options["label"])];
  const tax = apiTaxInfoOf(request.options);
  return {
    name: request.name,
    shortName: request.symbol,
    desc: request.description ?? "",
    totalSupply: Number(raise.totalAmount),
    raisedAmount: Number(raise.totalBAmount),
    saleRate: Number(raise.saleRate),
    reserveRate: 0,
    imgUrl: picture.imgUrl,
    raisedToken: raise.published,
    launchTime: picture.launchTime,
    funGroup: false,
    label: label ?? "",
    lpTradingFee: 0.0025,
    preSale: decimalOf(request.firstBuy?.base ?? 0n),
    clickFun: false,
    symbol: raise.symbol,
    dexType: "PANCAKE_SWAP",
    rushMode: false,
    onlyMPC: false,
    feePlan: request.options["antiSniperFee"] === true,
    ...linksOf(request),
    ...(tax === undefined ? {} : { tokenTaxInfo: tax }),
  };
}

// The picture, then the create request, with the access token the login gave.
async function uploadAndCreate(
  session: Session,
  access: string,
  launch: {
    readonly request: LaunchPinRequest;
    readonly raise: RaiseToken;
    readonly launchTime: number;
  },
): Promise<Step<{ readonly imgUrl: string; readonly signed: SignedCreate }>> {
  const headers = { "meme-web-access": access };
  const form = await formOf(launch.request.image);
  const upload = {
    step: "upload",
    path: "/private/token/upload",
    method: "POST",
    headers,
    form,
  } as const;
  const imgUrl = await ask(session, upload, textDataSchema);
  if (!imgUrl.ok) {
    return imgUrl;
  }
  const json = createRequestOf(launch.request, { ...launch, imgUrl: imgUrl.value });
  const create = {
    step: "create",
    path: "/private/token/create",
    method: "POST",
    headers,
    json,
  } as const;
  const signed = await ask(session, create, signedCreateSchema);
  return signed.ok ? ok({ imgUrl: imgUrl.value, signed: signed.value }) : signed;
}

// The raise token the launch's pair is now; one four.meme no longer opens is a refusal.
async function raiseNow(session: Session, placed: PlacedLaunch): Promise<Step<RaiseToken>> {
  const tokens = await readRaiseTokens(session.http, session.signal);
  if (!tokens.ok) {
    return tokens;
  }
  const raise = raiseOf(tokens.value, placed);
  return raise.ok ? raise : err("upload_pair_closed");
}

/** What an upload made: the picture's address, the signed create, and the raise it read. */
interface SignedUpload {
  readonly imgUrl: string;
  readonly signed: SignedCreate;
  readonly raise: RaiseToken;
}

// The raise, the login, the picture and the create request, in that order, each step's refusal
// ending the upload.
async function signedCreateOf(
  session: Session,
  launch: {
    readonly request: LaunchPinRequest;
    readonly placed: PlacedLaunch;
    readonly signIn: LaunchSignIn;
    readonly parts: LaunchParts;
  },
): Promise<Step<SignedUpload>> {
  const raise = await raiseNow(session, launch.placed);
  if (!raise.ok) {
    return raise;
  }
  const access = await logIn(session, launch.signIn);
  if (!access.ok) {
    return access;
  }
  const launchTime = launch.parts.clock.now();
  const made = await uploadAndCreate(session, access.value, {
    request: launch.request,
    raise: raise.value,
    launchTime,
  });
  return made.ok ? ok({ ...made.value, raise: raise.value }) : made;
}

function placedOf(request: LaunchPinRequest, parts: LaunchParts): PlacedLaunch {
  const placed = placeOf(request, parts);
  const label = fourmemeLabels[String(request.options["label"])];
  if (
    placed === undefined ||
    label === undefined ||
    extensions[request.image.contentType] === undefined
  ) {
    throw fault(
      "bad_launch",
      "four.meme launches here only on its chains and pairs, with a label it lists and a PNG, JPEG or WebP picture.",
    );
  }
  return placed;
}

/**
 * Uploads a four.meme launch through four.meme's API and asks it to sign the create call: the
 * public config's raise token for the pair, a nonce, the one sign-in the host's capability signs
 * for the launch wallet, the login, the picture, and the create request. The handle keeps what it
 * signed; the access token stays in this call. A refusal the owner can act on, such as this
 * machine's region, too many requests, the picture, a raise four.meme closed, a setting or a word,
 * answers it; any other, a missing sign-in or a refused one throws.
 */
export async function pinLaunch(
  request: LaunchPinRequest,
  parts: LaunchParts,
  options: LaunchPinOptions,
): Promise<LaunchPin | LaunchUploadRefused> {
  const { signal, signIn } = options;
  signal.throwIfAborted();
  const placed = placedOf(request, parts);
  if (signIn === undefined) {
    throw fault("no_sign_in", "A four.meme launch logs in with the launch wallet's sign-in.");
  }
  const wallet = walletAddressOf(request.wallet);
  const session = { http: parts.http, signal, wallet, network: placed.chain.apiNetwork };
  const made = await signedCreateOf(session, { request, placed, signIn, parts });
  if (!made.ok) {
    return { refused: made.error };
  }
  const { imgUrl, signed, raise } = made.value;
  const pin: FourmemePin = {
    createArg: signed.createArg,
    signature: signed.signature,
    requestId: signed.tokenId,
    serverTime: signed.serverTime,
    publishedRaise: String(maxRaisingOf(raise)),
  };
  return { metadataUri: imgUrl, pin: { ...pin } };
}

/**
 * Where four.meme's pin of an upload stands: `pinned` at once, since its API keeps the picture and
 * words as it answers. A handle this venue did not give throws.
 */
export async function pinStatusOf(pin: JsonValue, signal: AbortSignal): Promise<PinStatus> {
  signal.throwIfAborted();
  if (!fourmemePinSchema.safeParse(pin).success) {
    throw fault("bad_pin", "The pin is none four.meme gave.");
  }
  return Promise.resolve("pinned");
}
