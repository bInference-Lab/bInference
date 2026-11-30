import { BinferenceError, err, type JsonValue, ok } from "@binference/core";
import type { Amount } from "../amount.js";
import { type AccountRef, accountRefParts, printAccountRef } from "../caip/account-ref.js";
import { type AssetRef, assetRefParts, assetRefSchema } from "../caip/asset-ref.js";
import type { TxDraft } from "../transaction.js";
import type { LaunchOptionValue } from "../venues/launch-option.js";
import {
  type LaunchBuildRequest,
  type LaunchPinRequest,
  type LaunchTerms,
  type PinStatus,
  type WrittenPicture,
} from "../venues/launch-terms.js";
import { type WrittenWords, writtenWordsOf } from "../venues/launch-words.js";
import type { Launcher, UploadingLauncher } from "../venues/ports.js";
import { fakeApprovalData, fakeDraft } from "./fake-draft.js";
import { decodeFakeLaunch, fakeLaunchData } from "./fake-launch-data.js";
import { fakeWrittenPictureOf } from "./fake-launch-picture.js";
import { fakeLogIn } from "./fake-launch-sign-in.js";
import type { FakeLauncherOptions, FakePinScript } from "./fake-launcher-options.js";

/** A fake launcher, which tells a test what it uploaded and how often its pins were read. */
export interface FakeLauncher extends UploadingLauncher {
  /** Every upload it took, in order. */
  readonly uploads: () => readonly LaunchPinRequest[];
  /** How many times a pin's status was read. */
  readonly statusReads: () => number;
  /** Every signature its logins got, in order; none for a launcher that logs in to nothing. */
  readonly signIns: () => readonly string[];
}

const fakeCoin = assetRefSchema.parse("fake:1/slip44:1");
const fakeToken = assetRefSchema.parse("fake:1/token:0x000000e1");

function isCoin(asset: AssetRef): boolean {
  return asset === `${assetRefParts(asset).chain}/slip44:1`;
}

function routerOf(terms: LaunchTerms): AccountRef {
  const router = terms.contracts["router"];
  if (router === undefined) {
    throw new BinferenceError({
      code: "venue.no_contract",
      message: "The fake launchpad launches only through its router.",
    });
  }
  return router;
}

/** What the fake launchpad writes into a create call beyond its request. */
interface Written {
  readonly token: AssetRef;
  readonly options: Readonly<Record<string, LaunchOptionValue>>;
  readonly minOut: bigint;
  readonly words?: WrittenWords;
  readonly picture?: WrittenPicture;
  readonly lapsesAtMs?: number;
}

// An exact approval of an ERC-20 first buy's spend, then the create call, which pays the fee and
// a coin first buy as its value.
function buildSteps(request: LaunchBuildRequest, written: Written): readonly TxDraft[] {
  const router = accountRefParts(routerOf(request)).address;
  const { firstBuy, wallet } = request;
  const bought =
    firstBuy === undefined
      ? {}
      : {
          firstBuy: {
            spend: firstBuy,
            minOut: written.minOut,
            recipient: wallet,
          },
        };
  const data = fakeLaunchData({
    token: written.token,
    name: request.name,
    symbol: request.symbol,
    ...(request.metadataUri === undefined ? {} : { metadataUri: request.metadataUri }),
    pair: request.pair,
    feeBase: request.fee.base,
    ...bought,
    options: written.options,
    ...(written.words === undefined ? {} : { words: written.words }),
    ...(written.picture === undefined ? {} : { picture: written.picture }),
    ...(written.lapsesAtMs === undefined ? {} : { lapsesAtMs: written.lapsesAtMs }),
  });
  const coinSpend = firstBuy !== undefined && isCoin(firstBuy.asset) ? firstBuy.base : 0n;
  const create = fakeDraft(wallet, { to: router, value: request.fee.base + coinSpend, data });
  if (firstBuy === undefined || isCoin(firstBuy.asset)) {
    return [create];
  }
  const approval = fakeDraft(wallet, {
    to: assetRefParts(firstBuy.asset).assetReference,
    value: 0n,
    data: fakeApprovalData(router, firstBuy.base),
  });
  return [approval, create];
}

// The first buy's minimum its create call writes: the request's, none for a launcher that
// declares it carries none, or what the test scripts.
function writtenMinOut(options: FakeLauncherOptions, request: LaunchBuildRequest): bigint {
  const declared = options.noFirstBuyMin === true ? 0n : (request.firstBuyMinOut ?? 0n);
  return options.writesMinOut ?? declared;
}

// The values its build works out as its create call writes them: an account setting's address as
// an account on the launch wallet's chain, as the request's own accounts come.
function builtOf(options: FakeLauncherOptions, request: LaunchBuildRequest) {
  const chain = accountRefParts(request.wallet).chain;
  const entries = Object.entries(options.buildsSettings ?? {}).map(
    ([name, value]: readonly [string, LaunchOptionValue]) => {
      const isAccount = options.launchOptions?.some(
        (option) => option.name === name && option.type === "account",
      );
      const account =
        isAccount === true && typeof value === "string"
          ? printAccountRef({ chain, address: value })
          : undefined;
      return [name, account?.ok === true ? account.value : value] as const;
    },
  );
  return Object.fromEntries(entries);
}

// What the create call writes beyond the request: the token, the settings, the minimum, the
// picture and, for a launchpad that keeps them on chain, the words, each as the test scripts.
function writtenOf(options: FakeLauncherOptions, request: LaunchBuildRequest): Written {
  const words = options.writesWords ?? writtenWordsOf(request);
  return {
    token: options.token ?? fakeToken,
    options: options.writesOptions ?? { ...request.options, ...builtOf(options, request) },
    minOut: writtenMinOut(options, request),
    ...(options.wordLimits === undefined ? {} : { words }),
    ...fakeWrittenPictureOf(request, options.writesPictureSha256),
    ...(options.lapsesAtMs === undefined ? {} : { lapsesAtMs: options.lapsesAtMs }),
  };
}

function statusOf(script: FakePinScript, reads: number): PinStatus {
  if ("never" in script) {
    return "pending";
  }
  if ("failsAfterReads" in script) {
    return reads >= script.failsAfterReads ? "failed" : "pending";
  }
  return reads >= script.pinnedAfterReads ? "pinned" : "pending";
}

/** How a fake launcher records an upload and a pin read, each answering its count so far. */
interface PinRecord {
  readonly upload: (request: LaunchPinRequest) => number;
  readonly read: () => number;
  readonly signedIn: (signature: string) => void;
}

// The fake's upload and pin status: it logs in first when its options name a sign-in, an upload
// is kept and named, a pin goes as its script says.
function pinsOf(
  options: Pick<FakeLauncherOptions, "signsIn" | "refusesUpload"> & {
    readonly script: FakePinScript;
  },
  record: PinRecord,
): Pick<UploadingLauncher, "pin" | "pinStatus"> {
  const { script, signsIn, refusesUpload } = options;
  return {
    async pin(request, pinOptions) {
      pinOptions.signal.throwIfAborted();
      if (signsIn !== undefined) {
        record.signedIn(await fakeLogIn(signsIn, pinOptions));
      }
      if (refusesUpload !== undefined) {
        return { refused: refusesUpload };
      }
      const upload = record.upload(request);
      return await Promise.resolve({
        metadataUri: `ipfs://fake-${String(upload)}`,
        pin: { upload },
      });
    },
    async pinStatus(_pin: JsonValue, { signal }) {
      signal.throwIfAborted();
      return await Promise.resolve(statusOf(script, record.read()));
    },
  };
}

/**
 * Creates the launcher of a fake launchpad, for tests. It launches one token against one pair
 * through the launchpad's `router`, at a fixed fee and a fixed first-buy rate, uploads to nowhere
 * and pins as its script says. Its create call is a fake draft that {@link fakeLaunchData} writes.
 */
export function createFakeLauncher(options: FakeLauncherOptions = {}): FakeLauncher {
  const script = options.pin ?? { pinnedAfterReads: 1 };
  const uploads: LaunchPinRequest[] = [];
  const signatures: string[] = [];
  const signsIn = options.signsIn === undefined ? {} : { signsIn: options.signsIn };
  const refuses =
    options.refusesUpload === undefined ? {} : { refusesUpload: options.refusesUpload };
  const counted = { reads: 0 };
  const record = {
    upload: (request: LaunchPinRequest) => uploads.push(request),
    read: () => {
      counted.reads += 1;
      return counted.reads;
    },
    signedIn: (signature: string) => signatures.push(signature),
  };
  return {
    ...createFakeLinkLauncher(options),
    ...pinsOf({ script, ...signsIn, ...refuses }, record),
    uploads: () => [...uploads],
    statusReads: () => counted.reads,
    signIns: () => [...signatures],
  };
}

/**
 * Creates the launcher of a fake launchpad that uploads nothing and has no pin, as one whose
 * picture is a link setting the owner hosts (decision 0276). It launches as
 * {@link createFakeLauncher} does, with no metadata address in its create call.
 */
export function createFakeLinkLauncher(options: FakeLauncherOptions = {}): Launcher {
  const pair = options.pair ?? fakeCoin;
  const token = options.token ?? fakeToken;
  const tokensPerUnit = options.tokensPerUnit ?? 1000n;
  return {
    launchOptions: options.launchOptions ?? [],
    ...(options.noFirstBuyMin === true ? { noFirstBuyMin: true } : {}),
    ...(options.wordLimits === undefined ? {} : { wordLimits: options.wordLimits }),
    async quoteLaunch(terms, { signal }) {
      signal.throwIfAborted();
      const coin = assetRefSchema.parse(`${accountRefParts(terms.wallet).chain}/slip44:1`);
      const fee: Amount = { asset: coin, base: options.feeBase ?? 2000n };
      if (terms.pair !== pair || options.quoteFails !== undefined) {
        return await Promise.resolve(err(options.quoteFails ?? "no_route"));
      }
      const out =
        terms.firstBuy === undefined ? {} : { firstBuyOut: terms.firstBuy.base * tokensPerUnit };
      const quoted = Object.entries(options.quotesSettings ?? {}).filter(
        ([name]: readonly [string, LaunchOptionValue]) => terms.options[name] === undefined,
      );
      const settings = quoted.length === 0 ? {} : { settings: Object.fromEntries(quoted) };
      return await Promise.resolve(ok({ fee, tokenDecimals: 18, ...out, ...settings }));
    },
    async buildLaunch(request, { signal }) {
      signal.throwIfAborted();
      if (options.refusesBuild !== undefined) {
        return { refused: options.refusesBuild };
      }
      const built =
        options.buildsSettings === undefined ? {} : { settings: options.buildsSettings };
      return await Promise.resolve({
        token,
        steps: buildSteps(request, writtenOf(options, request)),
        ...built,
      });
    },
    decodeLaunch: decodeFakeLaunch,
  };
}
