import {
  type AccountRef,
  accountRefSchema,
  chainRefSchema,
  type Launcher,
  type LaunchOption,
  type LaunchQuoteFailure,
  type LaunchSettingsRefusal,
  type TxSimulator,
  type Venue,
} from "@binference/chain";
import { type ChainSignIn, signInMostBytes } from "@binference/chain/sign-in";
import {
  createFakeLauncher,
  createFakeLaunchpad,
  createFakeLinkLauncher,
  createFakePictureLauncher,
  createFakeVenue,
  type FakeLauncher,
  type FakeLauncherOptions,
  type FakePinScript,
} from "@binference/chain/testing";
import type { Id, JsonValue } from "@binference/core";
import { cardLineText, createFormatter } from "@binference/i18n";
import type { IntentRequest, IntentView, LaunchTokenRequest } from "@binference/protocol";
import { fixtureId } from "../contracts/store-fixtures.js";
import { createMemoryLaunchImages } from "../fakes/memory-launch-images.js";
import { testWalletRecord } from "../install/test-wallet-record.js";
import { testAgent, testCoin, testLimits, testNowMs, testWallet } from "../intents/test-intents.js";
import type { EngineCaller } from "../operations/engine-call.js";
import {
  startTestEngine,
  testCall,
  testCallers,
  testChains,
  type TestEngine,
  type TestEngineOptions,
} from "../operations/test-engine.js";
import { testLaunchSimulator } from "./test-launch-simulator.js";

// Token launches (decision 0234) on a fake launchpad whose launcher pins as each test scripts.

/** The fake launchpad's id. */
export const testPad = "fake-curve";
/** The test agent's launch wallet and its account. */
export const testLaunchWallet: Id<"wal"> = fixtureId("wal", 270);
/** The launch wallet's account on the fake chain. */
export const testLaunchAccount: AccountRef = accountRefSchema.parse("fake:1:0x000000d9");
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
// A PNG whose IHDR chunk tells a 64 by 48 picture: 24 bytes of header, then its chunk's rest.
const sizedPng = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 64,
  0, 0, 0, 48, 8, 6, 0, 0, 0,
]);
// The same PNG header telling a picture 1,025 pixels wide, one more than a written picture takes.
const widePng = sizedPng.map((byte, index) => [0, 0, 4, 1][index - 16] ?? byte);
const settings: readonly LaunchOption[] = [
  { name: "taxBps", type: "bps", max: 1000, default: 0 },
  { name: "buyback", type: "flag", default: false },
];
const pictureLinkSetting: LaunchOption = { name: "pictureLink", type: "link" };

/**
 * How the fake launchpad's build goes, when not as the fake builds it: it throws; it calls `stop`,
 * which a test points at an engine stop, and never answers; or it never answers, as in a crash.
 */
type BuildScript =
  | { readonly failsBuild: true }
  | { readonly onBuild: "stop"; readonly stop: () => void }
  | { readonly onBuild: "hang" };

/** How a test launch engine runs: its pins, its options, and whether it has a launch wallet. */
export interface Launching {
  readonly pin?: FakePinScript;
  readonly launcher?: BuildScript;
  /** Wraps the simulator a launch's steps run on. */
  readonly simulator?: (real: Pick<TxSimulator, "simulate">) => Pick<TxSimulator, "simulate">;
  readonly options?: TestEngineOptions;
  readonly hasLaunchWallet?: boolean;
  /** The launchpad's upload of the picture fails, as a launchpad whose API is down; it uploads. */
  readonly failsUpload?: boolean;
  /** The launchpad's create call carries no first-buy minimum, as it declares (decision 0270). */
  readonly noFirstBuyMin?: boolean;
  /**
   * The launchpad marks a create call only a launch wallet makes (decision 0271), which the launch
   * wallet's ceiling holds or lacks; it marks none when absent.
   */
  readonly createCall?: { readonly isHeld: boolean };
  /**
   * Methods of the launchpad's launcher in place of the fake's, such as the calls it names for a
   * launch's settings or a quote that caps the first buy (decision 0480).
   */
  readonly overrides?: Partial<Pick<Launcher, "launchCallsFor" | "quoteLaunch">>;
  /**
   * The launchpad uploads nothing and takes its picture as a `pictureLink` setting, as a launchpad
   * with no API for it (decision 0276); it uploads and pins when absent.
   */
  readonly takesPictureLink?: boolean;
  /**
   * The launchpad writes the picture into its create call, up to these bytes, and the digest it
   * writes when it lies about it (decision 0279); it uploads and pins when absent.
   */
  readonly writesPicture?: { readonly mostBytes: number; readonly sha256?: string };
  /**
   * The launchpad declares an optional amount setting, `sellTaxBps` for its card line, whose value
   * its quote works out as this when a launch leaves it out (decision 0280).
   */
  readonly quotesAmount?: string;
  /**
   * The launchpad declares an outside-only `creatorFeeRecipient` (decision 0277) that its quote
   * works out when a launch leaves it out, or its build always works out (decision 0280), as this.
   */
  readonly worksOutRecipient?: { readonly at: "quote" | "build"; readonly value: string };
  /** The launchpad's own card warnings, by name (decision 0281); none when absent. */
  readonly cardWarnings?: readonly string[];
  /** Why the launchpad cannot quote now (decision 0284); it quotes when absent. */
  readonly quoteFails?: LaunchQuoteFailure;
  /** Why the launchpad does not take any settings together (decision 0284); it takes them. */
  readonly refusesSettings?: LaunchSettingsRefusal;
  /**
   * The message the launchpad's pin signs in with before it uploads, as its API needs, against
   * the fake launchpad's template (decision 0477), and the launch wallet's ceiling: a `rule` for
   * the template, an `older` rule that lets a message take one byte fewer, or `none`. It logs in
   * to nothing when absent.
   */
  readonly signsIn?: { readonly message: string; readonly held: "rule" | "older" | "none" };
  /** The fake launchpad's launch fee in base units of the coin; 2,000 when absent. */
  readonly feeBase?: bigint;
  /**
   * A refusal the launchpad's API names for every upload or build, or when its create call lapses.
   */
  readonly api?: Pick<FakeLauncherOptions, "refusesUpload" | "lapsesAtMs" | "refusesBuild">;
  /** The launchpad declares that its calls pay back what they round off (decision 0476). */
  readonly refundsRounding?: boolean;
}

/** The create call a test launchpad marks as a launch wallet's alone. */
export const testCreateAbi: JsonValue = { type: "function", name: "create", inputs: [] };

/** The fake launchpad's sign-in on the fake chain, as the registry would hold it (decision 0477). */
const testPadSignIn: ChainSignIn = {
  chain: chainRefSchema.parse("fake:1"),
  venue: testPad,
  prefix: "Sign in to pad ",
  nonceCharacters: "0123456789",
  nonceMostBytes: 6,
};

// The launch wallet and the template a launchpad that signs in has, in custody and the registry.
const testSignIns = { launchWallets: new Set([testLaunchWallet]), signIns: [testPadSignIn] };

// The sign-in rule a test launch wallet's stored ceiling holds, as custody writes one, if any.
function heldSignInOf(launching: Launching): readonly JsonValue[] {
  const held = launching.signsIn?.held ?? "none";
  const bytes = signInMostBytes(testPadSignIn) - (held === "older" ? 1 : 0);
  const conditions = [{ value: testPadSignIn.prefix }, { value: String(bytes) }];
  return held === "none" ? [] : [{ method: "personal_sign", conditions }];
}

// What a test launch wallet's stored ceiling holds: the create call and the sign-in's rule, each
// when the test says its ceiling holds it.
function heldPolicyOf(launching: Launching): readonly JsonValue[] {
  return [
    ...(launching.createCall?.isHeld === true ? [testCreateAbi] : []),
    ...heldSignInOf(launching),
  ];
}

// The fake launchpad, with a create call only a launch wallet makes, and calls that pay back what
// they round off, when the test asks for them.
function launchpadOf(launcher: PadLauncher, launching: Launching): Venue {
  const pad = createFakeLaunchpad({ onCurve: [], launcher });
  const call = { contract: "router", abi: testCreateAbi, walletInputs: [], onlyWallet: "launch" };
  const declared = {
    ...(launching.createCall === undefined ? {} : { calls: [call] }),
    ...(launching.refundsRounding === true ? { refundsRounding: true } : {}),
  };
  return { ...pad, contracts: pad.contracts.map((item) => Object.assign({}, item, declared)) };
}

/**
 * A test engine for launches, with the fake launchpad's launcher: the one the launchpad uses, or,
 * for a launchpad that takes its picture as a link, a fake that tells it was never asked to pin.
 */
export interface TestLaunchEngine {
  readonly test: TestEngine;
  readonly launcher: FakeLauncher;
  /** Settles once the launchpad was asked to build. */
  readonly built: Promise<void>;
}

const never = async (): Promise<never> => new Promise<never>(() => undefined);
const downUpload = async (): Promise<never> => Promise.reject(new Error("The upload is down."));

// The fake launchpad's build as the script says.
function buildOf(script: BuildScript): PadLauncher["buildLaunch"] {
  if ("failsBuild" in script) {
    return async () => Promise.reject(new Error("The launchpad is down."));
  }
  if (script.onBuild === "hang") {
    return never;
  }
  return async () => {
    script.stop();
    return never();
  };
}

// The fake launcher with its build as the script says, and a promise that settles once it is asked.
function scripted<T extends PadLauncher>(launcher: T, script: BuildScript | undefined) {
  const reached = { resolve: (): void => undefined };
  const asked = new Promise<void>((resolve) => {
    reached.resolve = resolve;
  });
  const build: PadLauncher["buildLaunch"] =
    script === undefined
      ? async (request, call) => launcher.buildLaunch(request, call)
      : buildOf(script);
  const buildLaunch: PadLauncher["buildLaunch"] = async (request, call) => {
    reached.resolve();
    return build(request, call);
  };
  return { launcher: { ...launcher, buildLaunch }, built: asked };
}

/** The launcher a test launchpad uses, which may upload nothing. */
type PadLauncher = Omit<FakeLauncher, "pin" | "pinStatus" | "uploads" | "statusReads" | "signIns">;

// The launcher a launchpad that uploads nothing uses: one that takes a link, or one that writes
// the picture into its create call.
function uploadlessOf(launching: Launching, fakeOptions: FakeLauncherOptions): PadLauncher {
  const { writesPicture } = launching;
  if (writesPicture === undefined) {
    return createFakeLinkLauncher(fakeOptions);
  }
  const lies =
    writesPicture.sha256 === undefined ? {} : { writesPictureSha256: writesPicture.sha256 };
  return createFakePictureLauncher({ ...fakeOptions, ...lies, mostBytes: writesPicture.mostBytes });
}

// The outside-only recipient a test launchpad works out at its quote or its build, if any.
function recipientOf(launching: Launching): {
  readonly options: readonly LaunchOption[];
  readonly fake: Pick<FakeLauncherOptions, "quotesSettings" | "buildsSettings">;
} {
  const worked = launching.worksOutRecipient;
  if (worked === undefined) {
    return { options: [], fake: {} };
  }
  const isQuoted = worked.at === "quote";
  const option: LaunchOption = {
    name: "creatorFeeRecipient",
    type: "account",
    isOutsideOnly: true,
    ...(isQuoted ? { isOptional: true } : { isWorkedOut: true }),
  };
  const values = { creatorFeeRecipient: worked.value };
  return {
    options: [option],
    fake: isQuoted ? { quotesSettings: values } : { buildsSettings: values },
  };
}

// The message a test launchpad signs in with, if any, and the fee it charges when the test names
// one.
function signInOf(launching: Launching): Pick<FakeLauncherOptions, "signsIn" | "feeBase"> {
  const fee = launching.feeBase === undefined ? {} : { feeBase: launching.feeBase };
  return launching.signsIn === undefined ? fee : { ...fee, signsIn: launching.signsIn.message };
}

// The fake launchers of a test: the uploading fake that counts uploads and pin reads, and the one
// the launchpad uses, which uploads nothing for a launchpad that takes a link or writes the
// picture into its create call.
function launchersOf(launching: Launching) {
  const isLink = launching.takesPictureLink === true;
  const quoted = launching.quotesAmount;
  const optional: readonly LaunchOption[] =
    quoted === undefined ? [] : [{ name: "sellTaxBps", type: "amount", isOptional: true }];
  const fakeOptions = {
    launchOptions: [
      ...settings,
      ...optional,
      ...recipientOf(launching).options,
      ...(isLink ? [pictureLinkSetting] : []),
    ],
    ...(quoted === undefined ? {} : { quotesSettings: { sellTaxBps: quoted } }),
    ...recipientOf(launching).fake,
    ...(launching.pin === undefined ? {} : { pin: launching.pin }),
    ...(launching.noFirstBuyMin === true ? { noFirstBuyMin: true } : {}),
    ...(launching.quoteFails === undefined ? {} : { quoteFails: launching.quoteFails }),
    ...launching.api,
    ...signInOf(launching),
  };
  const counting = scripted(createFakeLauncher(fakeOptions), launching.launcher);
  if (!isLink && launching.writesPicture === undefined) {
    const pin = launching.failsUpload === true ? { pin: downUpload } : {};
    return { ...counting, pad: { ...counting.launcher, ...pin } };
  }
  const used = scripted(uploadlessOf(launching, fakeOptions), launching.launcher);
  return { launcher: counting.launcher, built: used.built, pad: used.launcher };
}

// The launchpad's launcher with its card warnings, its settings refusal and the methods in place
// of the fake's, when the test names them.
function warnedOf(launcher: PadLauncher, launching: Launching): PadLauncher {
  const { cardWarnings, refusesSettings, overrides } = launching;
  const named = { ...launcher, ...overrides };
  const warned = cardWarnings === undefined ? named : { ...named, cardWarnings };
  return refusesSettings === undefined
    ? warned
    : { ...warned, checkOptions: () => refusesSettings };
}

/**
 * A live test engine with a fake launchpad, the picture the owner uploaded from the CLI and, by
 * default, a launch wallet.
 */
export async function testLaunchEngine(launching: Launching = {}): Promise<TestLaunchEngine> {
  const { launcher, built, pad } = launchersOf(launching);
  const venues = [createFakeVenue(), launchpadOf(warnedOf(pad, launching), launching)];
  const { options = {}, hasLaunchWallet = true } = launching;
  const test = await startTestEngine({
    chains: testChains([testPad]),
    venues,
    chainSimulator: (launching.simulator ?? ((real) => real))(testLaunchSimulator(pad)),
    launchImages: createMemoryLaunchImages(
      new Map([
        ["upl_moon", png],
        ["upl_sized", sizedPng],
        ["upl_wide", widePng],
      ]),
      testCallers.cli.credential,
    ),
    wallets: [testWallet, testLaunchWallet],
    unboundFirstBuys: new Map([[chainRefSchema.parse("fake:1"), [testPad]]]),
    custodyWallets: new Map([[testLaunchWallet, testLaunchAccount]]),
    ...(launching.signsIn === undefined ? {} : { signIns: testSignIns }),
    ...options,
    agent: {
      mode: "live",
      limits: { ...testLimits, venues: ["fake-swap", testPad] },
      ...options.agent,
    },
  });
  if (hasLaunchWallet) {
    const record = testWalletRecord({
      id: testLaunchWallet,
      agentId: testAgent,
      label: "launches",
      createdAtMs: testNowMs,
      role: "launch",
    });
    const policy = { rules: heldPolicyOf(launching) };
    test.stores.install.addWallet({ ...record, ceiling: { ...record.ceiling, policy } });
  }
  return { test, launcher, built };
}

/** A live launch with a first buy, a description, a link and a tax setting. */
export const testLaunch: LaunchTokenRequest = {
  kind: "launchToken",
  agent: testAgent,
  reason: "Launch the cat",
  venue: testPad,
  name: "Moon Cat",
  symbol: "MCAT",
  image: "upl_moon",
  description: "A cat on the moon",
  links: { website: "https://moon.example" },
  pairWith: testCoin,
  firstBuy: { asset: testCoin, base: 1_000_000n },
  venueOptions: { taxBps: 300 },
};

/**
 * Proposes a request, by default as the owner on the CLI, who uploaded the test picture, and
 * answers its intent; a refusal fails the test.
 */
export async function proposeIntent(
  test: TestEngine,
  request: IntentRequest = testLaunch,
  caller: EngineCaller = testCallers.cli,
): Promise<IntentView> {
  const proposed = await test.engine.handlers["intent/propose"](testCall(request, caller));
  if (!proposed.ok) {
    throw new Error(`Expected an intent, got ${proposed.error}.`);
  }
  return proposed.value;
}

/** A launch's card as an owner reads it, line by line, in one language. */
export async function testCardText(
  test: TestEngine,
  view: IntentView,
  locale: "en" | "zh",
): Promise<readonly string[]> {
  const drawn = await test.engine.handlers["intent/card"](
    testCall({ intent: view.intent }, testCallers.cli),
  );
  if (!drawn.ok) {
    throw new Error(`Expected the card, got ${drawn.error}.`);
  }
  const formatter = createFormatter({ locale, timeZone: "UTC" });
  const display = { formatter, assets: drawn.value.assets };
  return drawn.value.lines.map((line) => cardLineText(line, display));
}

/** The test launch with two links and both its settings set. */
export const testSettledLaunch: LaunchTokenRequest = {
  ...testLaunch,
  links: { website: "https://moon.example", x: "https://x.com/mooncat" },
  venueOptions: { taxBps: 300, buyback: true },
};
