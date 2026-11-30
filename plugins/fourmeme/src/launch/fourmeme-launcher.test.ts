import {
  type AccountRef,
  accountRefSchema,
  type AssetRef,
  type HttpResponse,
  type LaunchOptionValue,
  type LaunchPin,
  type LaunchPinRequest,
  type Launcher,
  type LaunchSignIn,
} from "@binference/plugin-sdk";
import { decodeEvmDraft, encodeEvmDraft } from "@binference/plugin-sdk/evm";
import {
  builtLaunchOf,
  draftAt,
  launcherContract,
  successOf,
} from "@binference/plugin-sdk/testing";
import { parseEther } from "viem";
import { describe, expect, it } from "vitest";
import { type CreateArg, createArgBytesOf, createArgOf } from "../manager/create-arg.js";
import { createCallData, createCallOf } from "../manager/manager-calls.js";
import {
  cake,
  countedSignIn,
  fakeAccessToken,
  fixedClock,
  fourmemeApiFake,
  launchedToken,
  launcherOver,
  launchSimulator,
  launchWallet,
  recordedCreateAnswer,
  refusalAnswer,
  tut,
  wbnb,
} from "../testing/launch-fixtures.js";
import { bnb, bscChain, fourmemeContracts, plainToken, usdt } from "../testing/manager-fixtures.js";
import { recordedConfigBody } from "../testing/recorded-config.js";
import { type RecordedCreate, recordedCreates } from "../testing/recorded-creates.js";
import type { ApiStep } from "./fourmeme-api.js";

const live = { signal: new AbortController().signal };
const clock = fixedClock();
const recipient = accountRefSchema.parse(`${bscChain}:0x1234567890123456789012345678901234567890`);
const otherRecipient = accountRefSchema.parse(
  `${bscChain}:0x00000000000000000000000000000000000000AA`,
);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

// A TaxToken9 with every setting four.meme takes, against BNB, with a 0.01 BNB first buy.
const everySetting = {
  label: "ai",
  antiSniperFee: true,
  buyTaxBps: 500,
  sellTaxBps: 500,
  burnShareBps: 2_000,
  dividendShareBps: 3_000,
  liquidityShareBps: 3_000,
  recipientShareBps: 1_000,
  giggleCharityShareBps: 500,
  binanceCharityShareBps: 500,
  taxRecipient: recipient,
  dividendMinimum: 200_000,
};

const launch: LaunchPinRequest = {
  wallet: launchWallet,
  name: "Bnfrtest",
  symbol: "BNFT",
  pair: bnb,
  firstBuy: { asset: bnb, base: parseEther("0.01") },
  options: everySetting,
  contracts: fourmemeContracts,
  description: "binference test, do not launch",
  links: { website: "https://example.com", x: "https://x.com/example" },
  image: { contentType: "image/png", bytes: png },
};

const otherOptionSets: readonly Readonly<Record<string, LaunchOptionValue>>[] = [
  {
    label: "meme",
    antiSniperFee: false,
    buyTaxBps: 100,
    sellTaxBps: 300,
    burnShareBps: 1_000,
    dividendShareBps: 4_000,
    liquidityShareBps: 2_000,
    recipientShareBps: 2_000,
    giggleCharityShareBps: 400,
    binanceCharityShareBps: 600,
    taxRecipient: otherRecipient,
    dividendMinimum: 10_000,
  },
  { label: "deSci" },
];

// A trade call of TokenManager2: a call of the venue that is no create call.
const trade = encodeEvmDraft({
  from: launchWallet,
  to: fourmemeContracts["token-manager-2"] ?? launchWallet,
  value: 1n,
  data: "0x12345678",
});

function partsOf(answers: Readonly<Partial<Record<ApiStep, HttpResponse>>> = {}) {
  const http = fourmemeApiFake(clock, answers);
  const simulator = launchSimulator();
  const signing = countedSignIn();
  return { http, simulator, signing, launcher: launcherOver({ http, clock, simulator }) };
}

function subjectOf(pinned: LaunchPinRequest = launch) {
  const { launcher, signing } = partsOf();
  return {
    launcher,
    launch: pinned,
    otherOptionSets,
    otherPair: { ...pinned, pair: plainToken },
    other: trade,
    signIn: signing.signIn,
  };
}

// A launch's pin, its quote's fee, and the launcher's answer to its build.
async function pinAndAnswer(
  launcher: Launcher,
  request: LaunchPinRequest,
  given: { readonly signIn?: LaunchSignIn; readonly firstBuyMinOut?: bigint } = {},
) {
  const { signIn = countedSignIn().signIn, ...least } = given;
  const pin = (await launcher.pin?.(request, { ...live, signIn })) as LaunchPin;
  const fee = { asset: bnb, base: 0n };
  const { image: _image, ...terms } = request;
  const built = { ...terms, metadataUri: pin.metadataUri, pin: pin.pin, fee, ...least };
  return { pin, answer: await launcher.buildLaunch(built, live) };
}

// A launch's pin, its quote's fee, and its build, through the launcher's own steps.
async function pinAndBuild(
  launcher: Launcher,
  request: LaunchPinRequest,
  given: { readonly signIn?: LaunchSignIn; readonly firstBuyMinOut?: bigint } = {},
) {
  const { pin, answer } = await pinAndAnswer(launcher, request, given);
  return { pin, built: builtLaunchOf(answer) };
}

// The recorded config with the coin's raise at another amount, as at 18.1 BNB four.meme's public
// config answered on 2026-11-30; the recorded first buy's create call signed 18.2 BNB on
// 2026-11-28.
const coinRaisedAt = (raise: string): string =>
  recordedConfigBody.replace('"totalBAmount":"18.2"', `"totalBAmount":"${raise}"`);
const coinRaisedAt181 = coinRaisedAt("18.1");

// The build of the recorded first buy, signed at 18.2 BNB, with the coin's raise published at
// `raise`.
async function buildAtPublished(raise: string): Promise<string> {
  const asked = launchAsked(recordedCreates.firstBuy);
  const { answer } = await pinAndAnswer(partsOf(publishedAt(raise)).launcher, asked);
  return "refused" in answer ? answer.refused : "built";
}

// The API's answers with the coin's raise published at `raise` and the recorded first buy signed.
const publishedAt = (raise: string) => ({
  config: {
    status: 200,
    headers: { "content-type": "application/json" },
    body: coinRaisedAt(raise),
  },
  create: recordedCreateAnswer(recordedCreates.firstBuy),
});

// The settings a recorded create asked for, as the launch names them.
function settingsAsked(create: RecordedCreate): Readonly<Record<string, LaunchOptionValue>> {
  const info = create.asked.tokenTaxInfo ?? {};
  const bps = (name: string): number => Number(info[name] ?? 0) * 100;
  const shares: readonly (readonly [string, number])[] = [
    ["burnShareBps", "burnRate"],
    ["dividendShareBps", "divideRate"],
    ["liquidityShareBps", "liquidityRate"],
    ["recipientShareBps", "recipientRate"],
    ["giggleCharityShareBps", "giggleCharityRate"],
    ["binanceCharityShareBps", "binanceCharityRate"],
  ].flatMap(([name = "", field = ""]) => (bps(field) > 0 ? [[name, bps(field)] as const] : []));
  const isTaxed = create.asked.tokenTaxInfo !== undefined;
  const address = String(info["recipientAddress"] ?? "");
  return {
    label: create.asked.label === "AI" ? "ai" : "meme",
    antiSniperFee: create.asked.feePlan,
    ...(isTaxed ? { buyTaxBps: bps("feeRate"), sellTaxBps: bps("feeRateSell") } : {}),
    ...Object.fromEntries(shares),
    ...(address === "" ? {} : { taxRecipient: accountRefSchema.parse(`${bscChain}:${address}`) }),
    ...(bps("divideRate") > 0 ? { dividendMinimum: Number(info["minSharing"]) } : {}),
  };
}

// A sign-in custody refused.
const refusedSignIn = async () => Promise.resolve({ ok: false, error: "refused" } as const);

// The create request the API took, as JSON.
function createBodyOf(http: ReturnType<typeof fourmemeApiFake>): unknown {
  const create = http.seen.find((seen) => seen.step === "create");
  return JSON.parse(create?.body ?? "{}");
}

const pairs: Readonly<Record<string, AssetRef>> = { BNB: bnb, USDT: usdt, TUT: tut };

// The launch against another pair with no first buy.
function unbought(pair: AssetRef, from: LaunchPinRequest = launch): LaunchPinRequest {
  const { firstBuy: _firstBuy, ...rest } = from;
  return { ...rest, pair };
}

// The launch a recorded create asked for, from the wallet that logged in.
function launchAsked(create: RecordedCreate): LaunchPinRequest {
  const pair = pairs[create.asked.raise] ?? bnb;
  const buy = parseEther(create.asked.preSale);
  const asked = {
    ...unbought(pair),
    wallet: accountRefSchema.parse(`${bscChain}:${create.wallet}`),
    options: settingsAsked(create),
  };
  return buy === 0n ? asked : { ...asked, firstBuy: { asset: pair, base: buy } };
}

describe("the fourmeme launcher", () => {
  it.each(launcherContract({ create: () => subjectOf() }))(
    "follows the launcher contract against BNB: $name",
    async ({ run }) => {
      await expect(run()).resolves.toBeUndefined();
    },
  );

  it.each(
    launcherContract({
      create: () =>
        subjectOf({ ...launch, pair: usdt, firstBuy: { asset: usdt, base: parseEther("5") } }),
    }),
  )("follows the launcher contract against USDT: $name", async ({ run }) => {
    await expect(run()).resolves.toBeUndefined();
  });

  it.each(Object.entries(recordedCreates))(
    "reads back the recorded %s create as the launch it asked for, lapsing 90 s after signing",
    async (_name, create) => {
      const { launcher } = partsOf({ create: recordedCreateAnswer(create) });
      const asked = launchAsked(create);
      const { built } = await pinAndBuild(launcher, asked);
      const decoded = successOf(
        launcher.decodeLaunch(draftAt(built.steps, built.steps.length - 1)),
      );
      expect(decoded.options).toStrictEqual(asked.options);
      expect(decoded.firstBuy?.spend).toStrictEqual(asked.firstBuy);
      expect(decoded.lapsesAtMs).toBe((create.serverTime + 90) * 1_000);
      expect(decoded.token).toBe(`${bscChain}/erc20:${launchedToken}`);
    },
  );

  it("signs in once per launch, only in its upload, and keeps the access token out of the pin", async () => {
    const { launcher, http } = partsOf();
    const signing = countedSignIn();
    await launcher.quoteLaunch(launch, live);
    const { pin, built } = await pinAndBuild(launcher, launch, { signIn: signing.signIn });
    await launcher.pinStatus?.(pin.pin, live);
    launcher.decodeLaunch(draftAt(built.steps, 0));
    expect(signing.messages).toStrictEqual(["You are sign in Meme 995135"]);
    expect(JSON.stringify(pin)).not.toContain(fakeAccessToken);
    const carried = http.seen.filter((seen) => seen.headers["meme-web-access"] === fakeAccessToken);
    expect(carried.map((seen) => seen.step)).toStrictEqual(["upload", "create"]);
    expect(http.seen.map((seen) => seen.step)).toStrictEqual([
      "config",
      "config",
      "nonce",
      "login",
      "upload",
      "create",
    ]);
  });

  it("asks the API for the published raise, the label's text and every setting it signs", async () => {
    const { launcher, http } = partsOf();
    await pinAndBuild(launcher, launch);
    expect(createBodyOf(http)).toMatchObject({
      name: "Bnfrtest",
      shortName: "BNFT",
      label: "AI",
      preSale: "0.01",
      feePlan: true,
      symbol: "BNB",
      raisedAmount: 18.2,
      dexType: "PANCAKE_SWAP",
      lpTradingFee: 0.0025,
      onlyMPC: false,
      rushMode: false,
      clickFun: false,
      funGroup: false,
      launchTime: clock.now(),
      webUrl: "https://example.com",
      twitterUrl: "https://x.com/example",
      raisedToken: {
        symbol: "BNB",
        symbolAddress: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
        status: "PUBLISH",
      },
      tokenTaxInfo: {
        feeRate: 5,
        feeRateSell: 5,
        burnRate: 20,
        divideRate: 30,
        liquidityRate: 30,
        recipientRate: 10,
        giggleCharityRate: 5,
        binanceCharityRate: 5,
        recipientAddress: "0x1234567890123456789012345678901234567890",
        minSharing: 200_000,
      },
    });
  });

  it("builds an exact approval and the create call for a USDT first buy, and the coin as value for BNB", async () => {
    const { launcher } = partsOf();
    const coin = await pinAndBuild(launcher, launch);
    const usdtBuy = { ...launch, pair: usdt, firstBuy: { asset: usdt, base: parseEther("5") } };
    const token = await pinAndBuild(launcher, usdtBuy);
    expect(coin.built.steps.map((step) => successOf(decodeEvmDraft(step)).value)).toStrictEqual([
      parseEther("0.01"),
    ]);
    const [approval, create] = token.built.steps.map((step) => successOf(decodeEvmDraft(step)));
    expect(approval?.data).toBe(
      "0x095ea7b30000000000000000000000005c952063c7fc8610ffdb798152d69f0b9550762b0000000000000000000000000000000000000000000000004563918244f40000",
    );
    expect(create?.value).toBe(0n);
  });

  it("holds the first buy at the raise the API signed, not the config's, to the card's least", async () => {
    const answers = {
      config: {
        status: 200,
        headers: { "content-type": "application/json" },
        body: coinRaisedAt181,
      },
      create: recordedCreateAnswer(recordedCreates.firstBuy),
    };
    const asked = launchAsked(recordedCreates.firstBuy);
    const { launcher } = partsOf(answers);
    const quoted = successOf(await launcher.quoteLaunch(asked, live)).firstBuyOut as bigint;
    const kept = { firstBuyMinOut: (quoted * 99n) / 100n };
    await expect(pinAndBuild(launcher, asked, kept)).resolves.toBeDefined();
    const exact = { firstBuyMinOut: quoted };
    await expect(pinAndAnswer(partsOf(answers).launcher, asked, exact)).resolves.toMatchObject({
      answer: { refused: "raise_moved" },
    });
  });

  it("refuses raise_moved when the signed raise is more than 5% from the published one", async () => {
    const answers = await Promise.all(["19.1", "19.2", "17.4", "17.3"].map(buildAtPublished));
    expect(answers).toStrictEqual(["built", "raise_moved", "built", "raise_moved"]);
  });

  it("sends an empty description and no links for a launch with no words, as the API took them", async () => {
    const { launcher, http } = partsOf({ create: recordedCreateAnswer(recordedCreates.noWords) });
    const {
      description: _description,
      links: _links,
      ...unworded
    } = launchAsked(recordedCreates.noWords);
    const { built } = await pinAndBuild(launcher, unworded);
    const body = createBodyOf(http) as Readonly<Record<string, unknown>>;
    expect(body["desc"]).toBe("");
    expect(["webUrl", "twitterUrl", "telegramUrl"].filter((link) => link in body)).toStrictEqual(
      [],
    );
    expect(launcher.decodeLaunch(draftAt(built.steps, 0))).toMatchObject({ ok: true });
  });

  it("quotes the launch fee and the first buy's tokens, less with a buy tax", async () => {
    const { launcher } = partsOf();
    const plainLaunch = { ...launch, options: { label: "meme", antiSniperFee: false } };
    const plain = successOf(await launcher.quoteLaunch(plainLaunch, live));
    const taxed = successOf(await launcher.quoteLaunch(launch, live));
    expect(plain.fee).toStrictEqual({ asset: bnb, base: 0n });
    expect(plain.firstBuyOut).toBe(1_703_311_028_069_870_000_000_000n);
    expect(taxed.firstBuyOut).toBeLessThan(plain.firstBuyOut as bigint);
  });

  it("refuses a raise the API has not opened, one it does not list, and WBNB as a token", async () => {
    const { launcher } = partsOf();
    const quote = async (pair: AssetRef) => launcher.quoteLaunch(unbought(pair), live);
    await expect(quote(cake)).resolves.toStrictEqual({ ok: false, error: "pair_closed" });
    await expect(quote(plainToken)).resolves.toStrictEqual({ ok: false, error: "no_route" });
    await expect(quote(wbnb)).resolves.toStrictEqual({ ok: false, error: "no_route" });
  });

  it("refuses a first buy larger than the curve sells", async () => {
    const { launcher } = partsOf();
    const whale = { ...launch, firstBuy: { asset: bnb, base: parseEther("100") } };
    await expect(launcher.quoteLaunch(whale, live)).resolves.toStrictEqual({
      ok: false,
      error: "dry_run_failed",
    });
  });

  it.each([
    ["config", refusalAnswer(-1115, "Too many create token requests"), "upload_busy"],
    [
      "config",
      { status: 403, headers: { "content-type": "text/html" }, body: "<html>blocked</html>" },
      "upload_region",
    ],
  ] as const)("quotes a %s refusal it can name: %#", async (step, answer, error) => {
    const { launcher } = partsOf({ [step]: answer });
    await expect(launcher.quoteLaunch(launch, live)).resolves.toStrictEqual({ ok: false, error });
  });

  // The refusals four.meme answered on 2026-11-28, and constructed ones for a firewall, a region and
  // the picture.
  it.each([
    ["create", refusalAnswer(-1115, "Too many create token requests"), "upload_busy"],
    [
      "create",
      refusalAnswer(-1010, "Data sent for parameter fee rate sell is not valid"),
      "upload_settings",
    ],
    [
      "create",
      refusalAnswer(-1010, "Data sent for parameter assign fee rate is not valid"),
      "upload_settings",
    ],
    [
      "create",
      refusalAnswer(
        -2011,
        "Invalid minSharing: must end with at least 5 zeros and start with a digit from 1 to 9 (e.g. 10,000 / 200,000).",
      ),
      "upload_settings",
    ],
    ["create", refusalAnswer(-1009, "Invalid data sent for a parameter", 400), "upload_settings"],
    [
      "create",
      refusalAnswer(-1010, "Data sent for parameter symbol is not valid"),
      "upload_pair_closed",
    ],
    [
      "create",
      refusalAnswer(-1010, "Data sent for parameter image url is not valid"),
      "upload_picture",
    ],
    [
      "create",
      refusalAnswer(-1010, "Data sent for parameter short name is not valid"),
      "upload_words",
    ],
    ["create", { status: 429, headers: {}, body: "" }, "upload_busy"],
    [
      "nonce",
      { status: 403, headers: { "content-type": "text/html" }, body: "<html>blocked</html>" },
      "upload_region",
    ],
    ["login", refusalAnswer(-1, "Service is not available in your region", 451), "upload_region"],
    ["upload", refusalAnswer(-1, "file too large"), "upload_picture"],
    // Constructed: a code says what it means whatever the words, and a word of the request's own
    // parts comes before a word of a region.
    ["create", refusalAnswer(-1009, "Invalid image label", 400), "upload_settings"],
    ["create", refusalAnswer(-1010, "Data sent for parameter name is restricted"), "upload_words"],
    ["login", refusalAnswer(-1, "Login is restricted in your country"), "upload_region"],
  ] as const)("answers a %s refusal the owner can act on: %#", async (step, answer, refused) => {
    const { launcher } = partsOf({ [step]: answer });
    const signIn = countedSignIn().signIn;
    await expect(launcher.pin?.(launch, { ...live, signIn })).resolves.toStrictEqual({ refused });
  });

  it("answers a raise the API closed after the quote, before any sign-in", async () => {
    const { launcher } = partsOf();
    const signing = countedSignIn();
    const closed = unbought(cake);
    await expect(
      launcher.pin?.(closed, { ...live, signIn: signing.signIn }),
    ).resolves.toStrictEqual({
      refused: "upload_pair_closed",
    });
    expect(signing.messages).toStrictEqual([]);
  });

  it("throws a refusal the owner cannot act on with the API's words, and an outage as retryable", async () => {
    const signIn = countedSignIn().signIn;
    const odd = partsOf({ create: refusalAnswer(-9999, "Server is busy\u0007") }).launcher;
    await expect(odd.pin?.(launch, { ...live, signIn })).rejects.toMatchObject({
      code: "fourmeme.api_refused",
      message: "four.meme's API refused the launch's create step: Server is busy ",
    });
    // Constructed: an upload refused for the login, not the file, is no fault of the picture.
    const expired = partsOf({ upload: refusalAnswer(-1, "Access token expired") }).launcher;
    await expect(expired.pin?.(launch, { ...live, signIn })).rejects.toMatchObject({
      code: "fourmeme.api_refused",
    });
    const down = partsOf({ create: { status: 502, headers: {}, body: "" } }).launcher;
    await expect(down.pin?.(launch, { ...live, signIn })).rejects.toMatchObject({
      code: "fourmeme.api_unavailable",
      retryable: true,
    });
  });

  it("throws without a sign-in, and for a refused one", async () => {
    const { launcher } = partsOf();
    await expect(launcher.pin?.(launch, live)).rejects.toMatchObject({
      code: "fourmeme.no_sign_in",
    });
    await expect(launcher.pin?.(launch, { ...live, signIn: refusedSignIn })).rejects.toMatchObject({
      code: "fourmeme.sign_in_refused",
    });
  });

  it("refuses to build a create call whose dry run fails, or whose raise is not the pair's", async () => {
    const http = fourmemeApiFake(clock);
    const failing = launcherOver({ http, clock, simulator: launchSimulator(launchedToken, true) });
    await expect(pinAndBuild(failing, launch)).rejects.toMatchObject({
      code: "fourmeme.dry_run_failed",
    });
    const { launcher } = partsOf({ create: recordedCreateAnswer(recordedCreates.memeRaise) });
    await expect(pinAndBuild(launcher, unbought(usdt))).rejects.toMatchObject({
      code: "fourmeme.bad_create",
    });
  });

  it("reads no create call it did not build, nor one to another contract", async () => {
    const { launcher } = partsOf();
    const { built } = await pinAndBuild(launcher, launch);
    const create = successOf(decodeEvmDraft(draftAt(built.steps, 0)));
    const other = encodeEvmDraft({
      from: launchWallet,
      to: launchWallet,
      value: create.value,
      data: create.data,
    });
    expect(launcher.decodeLaunch(other)).toStrictEqual({ ok: false, error: "unknown_call" });
    expect(partsOf().launcher.decodeLaunch(draftAt(built.steps, 0))).toStrictEqual({
      ok: false,
      error: "unknown_call",
    });
  });

  it("reads no create call whose arguments differ from the ones its build checked", async () => {
    const { launcher } = partsOf();
    const { built } = await pinAndBuild(launcher, launch);
    const create = successOf(decodeEvmDraft(draftAt(built.steps, 0)));
    const call = createCallOf(create.data) as NonNullable<ReturnType<typeof createCallOf>>;
    const arg = createArgOf(call.args) as CreateArg;
    const renamed = createArgBytesOf({ ...arg, name: `${arg.name}x` });
    const data = createCallData({ args: renamed, signature: call.signature });
    const to = fourmemeContracts["token-manager-2"] as AccountRef;
    const other = encodeEvmDraft({ from: launchWallet, to, value: create.value, data });
    expect(launcher.decodeLaunch(draftAt(built.steps, 0))).toMatchObject({ ok: true });
    expect(launcher.decodeLaunch(other)).toStrictEqual({ ok: false, error: "unknown_call" });
  });
});
