import {
  type AccountRef,
  accountRefParts,
  accountRefSchema,
  type AssetRef,
  assetRefSchema,
  type Clock,
  type Http,
  type HttpRequest,
  type HttpResponse,
  type LaunchpadVenue,
  type LaunchSignIn,
  ok,
  type SimulatedStep,
  type TxDraft,
  type TxSimulator,
  type UploadingLauncher,
} from "@binference/plugin-sdk";
import {
  createManualClock,
  type ManualClock,
  type ScriptedHttp,
} from "@binference/plugin-sdk/testing";
import {
  type Address,
  encodeAbiParameters,
  type Hex,
  parseAbiParameters,
  toEventSelector,
} from "viem";
import { z } from "zod";
import { createFourmemeVenue } from "../fourmeme-venue.js";
import { launchSale, launchSupply } from "../launch/first-buy.js";
import type { ApiStep } from "../launch/fourmeme-api.js";
import { createArgBytesOf, type Template, type TemplateTax } from "../manager/create-arg.js";
import {
  answersForCalls,
  bnb,
  bscChain,
  managerAddress,
  recordedAnswers,
  scriptedManager,
  usd1,
  usdt,
} from "./manager-fixtures.js";
import { recordedConfigBody } from "./recorded-config.js";
import type { RecordedCreate } from "./recorded-creates.js";

/** WBNB on BSC, by which four.meme's public config names a raise in BNB. */
export const wbnb: AssetRef = assetRefSchema.parse(
  `${bscChain}/erc20:0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c`,
);

/** TUT on BSC, a meme raise of four.meme's public config. */
export const tut: AssetRef = assetRefSchema.parse(
  `${bscChain}/erc20:0xCAAE2A2F939F51d97CdFa9A86e79e3F085b799f3`,
);

/** CAKE on BSC, a raise four.meme's public config lists but had not opened (`INIT`). */
export const cake: AssetRef = assetRefSchema.parse(
  `${bscChain}/erc20:0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82`,
);

/** The token the simulator's create call makes, a stand-in address. */
export const launchedToken: Address = "0x1111111111111111111111111111111111114444";

const manager = managerAddress.toLowerCase();

// TokenManager2's launch reads on BSC, recorded with `cast` at block 136597207 on 2026-11-30:
// `_launchFee()` 0, `_tradingFeeRate()` 100, and `_templates(3)` and `_templates(122)`, the USDT
// and TUT raises.
const launchReads: readonly (readonly [Hex, Hex])[] = [
  ["0x009523a2", `0x${"0".repeat(64)}`],
  ["0x3472aee7", `0x${"64".padStart(64, "0")}`],
  [
    `0x4ed7fdcd${"3".padStart(64, "0")}`,
    "0x00000000000000000000000055d398326f99059ff775485246999027b31979550000000000000000000000000000000000000000000000d8d726b7177a80000000000000000000000000000000000000000000000000028a857425466f8000000000000000000000000000000000000000000000033b2e3c9fd0803ce800000000000000000000000000000000000000000000000295be96e6406697200000000000000000000000000000000000000000000000000000000000000000000000",
  ],
  [
    `0x4ed7fdcd${"7a".padStart(64, "0")}`,
    `0x000000000000000000000000caae2a2f939f51d97cdfa9a86e79e3f085b799f3${"0".repeat(320)}`,
  ],
];

/** TokenManager2's recorded trade and launch reads on a scripted failover. */
function launchManager(): ReturnType<typeof scriptedManager> {
  const calls = launchReads.map(([data, result]) => [{ to: manager, data }, { result }] as const);
  return scriptedManager(answersForCalls(recordedAnswers, calls));
}

/** One request the API fake took: its step, method, path, headers and body. */
interface ApiRequestSeen {
  readonly step: ApiStep;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** four.meme's API answered from recordings and constructed creates, keeping what it was asked. */
export interface FourmemeApiFake extends ScriptedHttp {
  readonly seen: readonly ApiRequestSeen[];
}

const json = (body: string, status = 200): HttpResponse => ({
  status,
  headers: { "content-type": "application/json" },
  body,
});

/** The access token the fake's login gives, a stand-in for four.meme's. */
export const fakeAccessToken = "test-access-token-not-four-memes";

// The answers of the nonce, the login and the upload, recorded on 2026-11-28; the access token is a
// stand-in, never a real one.
const recordedSteps: Readonly<Partial<Record<ApiStep, HttpResponse>>> = {
  config: json(recordedConfigBody),
  nonce: json('{"code":0,"msg":"success","data":"995135"}'),
  login: json(`{"code":0,"msg":"success","data":"${fakeAccessToken}"}`),
  upload: json(
    '{"code":0,"msg":"success","data":"https://static.four.meme/market/11292yZiqEztf3.png"}',
  ),
};

const paths: Readonly<Record<string, ApiStep>> = {
  "/public/config": "config",
  "/private/user/nonce/generate": "nonce",
  "/private/user/login/dex": "login",
  "/private/token/upload": "upload",
  "/private/token/create": "create",
};

// The raise templates TokenManager2 lists for the recorded raises.
const raiseIndexes: Readonly<Record<string, number>> = { BNB: 0, USDT: 3, TUT: 122 };

const createBodySchema = z.object({
  name: z.string(),
  shortName: z.string(),
  raisedAmount: z.number(),
  preSale: z.string(),
  feePlan: z.boolean(),
  raisedToken: z.object({ symbol: z.string() }),
  tokenTaxInfo: z.record(z.string(), z.union([z.number(), z.string()])).optional(),
});

function baseUnitsOf(text: string): bigint {
  const [whole = "0", fraction = ""] = text.split(".");
  return BigInt(whole) * 10n ** 18n + BigInt(fraction.padEnd(18, "0").slice(0, 18));
}

function taxOf(info: Readonly<Record<string, number | string>>): TemplateTax {
  const percent = (name: string): number => Number(info[name] ?? 0);
  const recipient = String(info["recipientAddress"] ?? "");
  const dividend = percent("divideRate");
  return {
    buyPercent: percent("feeRate"),
    sellPercent: percent("feeRateSell"),
    recipientPercent: percent("recipientRate"),
    dividendPercent: dividend,
    burnPercent: percent("burnRate"),
    liquidityPercent: percent("liquidityRate"),
    giggleCharityPercent: percent("giggleCharityRate"),
    binanceCharityPercent: percent("binanceCharityRate"),
    ...(recipient === ""
      ? {}
      : { recipient: z.templateLiteral(["0x", z.string()]).parse(recipient) }),
    ...(dividend > 0 ? { dividendMinimum: BigInt(percent("minSharing")) } : {}),
  };
}

/**
 * A create answer the fake constructs from the request, as four.meme's answers lay one out: its
 * template, raise, first buy and words, signed now with a stand-in signature.
 */
function constructedCreate(
  body: string,
  request: { readonly id: number; readonly nowS: number },
): HttpResponse {
  const asked = createBodySchema.parse(JSON.parse(body));
  const template: Template = {
    raiseIndex: raiseIndexes[asked.raisedToken.symbol] ?? 999,
    antiSniperFee: asked.feePlan,
    ...(asked.tokenTaxInfo === undefined ? {} : { tax: taxOf(asked.tokenTaxInfo) }),
  };
  const createArg = createArgBytesOf({
    requestId: BigInt(request.id),
    salt: `0x${"5a".repeat(32)}`,
    name: asked.name,
    symbol: asked.shortName,
    totalSupply: launchSupply,
    saleAmount: launchSale,
    template,
    maxRaising: baseUnitsOf(String(asked.raisedAmount)),
    firstBuy: baseUnitsOf(asked.preSale),
    signedAtS: BigInt(request.nowS),
  });
  const data = {
    tokenId: request.id,
    serverTime: request.nowS,
    createArg,
    signature: `0x${"ab".repeat(65)}`,
  };
  return json(JSON.stringify({ code: 0, msg: "success", data }));
}

/** A recorded create's answer, its arguments and signature as four.meme gave them. */
export function recordedCreateAnswer(create: RecordedCreate): HttpResponse {
  const { tokenId, serverTime, createArg, signature } = create;
  const data = { tokenId, serverTime, template: create.template, createArg, signature };
  return json(JSON.stringify({ code: 0, msg: "success", data }));
}

/** A refusal four.meme's API answers in its envelope, with a 200 unless another status is given. */
export function refusalAnswer(code: number, msg: string, status = 200): HttpResponse {
  return json(JSON.stringify({ code, msg }), status);
}

/**
 * four.meme's API on recorded answers: the public config cut to six raises, the nonce, login and
 * upload as they answered, and each create constructed from its request unless `answers` names
 * another for a step. Any other URL throws.
 */
export function fourmemeApiFake(
  clock: Clock,
  answers: Readonly<Partial<Record<ApiStep, HttpResponse>>> = {},
): FourmemeApiFake {
  const seen: ApiRequestSeen[] = [];
  const asked: HttpRequest[] = [];
  let id = 103_413_000;
  return {
    seen,
    requests: () => [...asked],
    async request(request) {
      request.signal.throwIfAborted();
      asked.push(request);
      const step = paths[new URL(request.url).pathname.replace("/meme-api/v1", "")];
      if (step === undefined || !request.url.startsWith("https://four.meme/meme-api/v1/")) {
        throw new Error(`No answer of four.meme's API is recorded for ${request.url}.`);
      }
      const body = request.body ?? (request.bodyBytes === undefined ? undefined : "<bytes>");
      seen.push({ step, headers: request.headers ?? {}, ...(body === undefined ? {} : { body }) });
      id += 1;
      const given = answers[step] ?? recordedSteps[step];
      const nowS = Math.floor(clock.now() / 1_000);
      return Promise.resolve(given ?? constructedCreate(request.body ?? "{}", { id, nowS }));
    },
  };
}

const tokenCreate = toEventSelector(
  "TokenCreate(address,address,uint256,string,string,uint256,uint256,uint256)",
);
const tokenCreateData = parseAbiParameters(
  "address creator, address token, uint256 requestId, string name, string symbol, uint256 totalSupply, uint256 launchTime, uint256 launchFee",
);

/**
 * A simulator that runs every draft and has the last one's TokenManager2 write `TokenCreate` of
 * `token` for the wallet that sends it, or reverts every draft; it keeps each run's drafts.
 */
export function launchSimulator(
  token: Address = launchedToken,
  reverts = false,
): Pick<TxSimulator, "simulate"> & { readonly runs: readonly (readonly TxDraft[])[] } {
  const runs: (readonly TxDraft[])[] = [];
  return {
    runs,
    async simulate(drafts, { signal }) {
      signal.throwIfAborted();
      runs.push(drafts);
      const creator = accountRefParts(
        drafts.at(-1)?.from ??
          accountRefSchema.parse(`${bscChain}:0x0000000000000000000000000000000000000001`),
      ).address;
      const data = encodeAbiParameters(tokenCreateData, [
        z.templateLiteral(["0x", z.string()]).parse(creator),
        token,
        1n,
        "Bnfrtest",
        "BNFT",
        launchSupply,
        0n,
        0n,
      ]);
      const log = {
        emitter: accountRefSchema.parse(`${bscChain}:${managerAddress}`),
        topics: [tokenCreate],
        data,
      };
      const steps = drafts.map((_draft, at): SimulatedStep => ({
        status: reverts ? "reverted" : "success",
        gasUsed: 0n,
        transfers: [],
        approvals: [],
        logs: at === drafts.length - 1 && !reverts ? [log] : [],
      }));
      return Promise.resolve(steps);
    },
  };
}

/** A sign-in that signs every message with a stand-in signature and counts what it signed. */
export interface CountedSignIn {
  readonly signIn: LaunchSignIn;
  readonly messages: readonly string[];
}

/** A sign-in for tests: each message signed, kept, and answered with a stand-in signature. */
export function countedSignIn(): CountedSignIn {
  const messages: string[] = [];
  return {
    messages,
    signIn: async (message, { signal }) => {
      signal.throwIfAborted();
      messages.push(message);
      return Promise.resolve(ok(`0x${"cd".repeat(65)}`));
    },
  };
}

/** A clock at a fixed time, for tests: 2026-11-28, a minute after the first recorded create. */
export function fixedClock(nowMs = 1_795_894_557_000): ManualClock {
  return createManualClock(nowMs);
}

/** What a launcher under test runs on. */
export interface LauncherParts {
  readonly http: Http;
  readonly clock: Clock;
  readonly simulator: Pick<TxSimulator, "simulate">;
}

/** The venue on BSC with its launches on the given parts, over the recorded launch reads. */
export function launchVenueOver(parts: LauncherParts): LaunchpadVenue {
  const chains = [
    { chain: bscChain, nativeAsset: bnb, quoteTokens: [usdt, usd1], rpc: launchManager() },
  ];
  const launchChains = [
    { chain: bscChain, simulator: parts.simulator, wrappedCoin: wbnb, apiNetwork: "BSC" },
  ];
  return createFourmemeVenue({
    chains,
    launches: { http: parts.http, clock: parts.clock, chains: launchChains },
  });
}

/** The launcher of {@link launchVenueOver}. */
export function launcherOver(parts: LauncherParts): UploadingLauncher {
  const { launcher } = launchVenueOver(parts);
  if (launcher?.pin === undefined || launcher.pinStatus === undefined) {
    throw new Error("The four.meme venue has no uploading launcher.");
  }
  return { ...launcher, pin: launcher.pin, pinStatus: launcher.pinStatus };
}

/** The launch wallet the tests launch from, a stand-in. */
export const launchWallet: AccountRef = accountRefSchema.parse(
  `${bscChain}:0x5d168b997fd02aBEB31573FA2ec842485A619015`,
);
