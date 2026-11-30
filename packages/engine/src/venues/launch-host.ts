import {
  assetRefParts,
  type ChainRef,
  type ChainRegistry,
  type LaunchBuildRefusal,
  type LaunchOption,
  launchOptionsSchema,
  type LaunchPin,
  type LaunchQuote,
  type LaunchQuoteFailure,
  type LaunchSettingsRefusal,
  type LaunchUploadRefusal,
  type LaunchWords,
  type PinStatus,
  pinStatusSchema,
  type RegisteredChain,
  type Venue,
} from "@binference/chain";
import type { SignInTemplate } from "@binference/chain/sign-in";
import { BinferenceError, type Clock, err, type JsonValue, type Result } from "@binference/core";
import type { LaunchTokenRequest } from "@binference/protocol";
import { z } from "zod";
import { callVenue, type VenueCallOptions } from "./call-venue.js";
import { hostVenues } from "./hosted-venue.js";
import {
  buildLaunch,
  type HostedLaunch,
  type LaunchContext,
  type LaunchPlan,
  type LaunchRefused,
  type UploadedPicture,
  type LaunchUpload,
  pinLaunch,
  quoteLaunch,
} from "./launch-calls.js";
import {
  declarationsOf,
  type HostedLauncher,
  type PicturePlace,
  placeOf,
} from "./launch-declarations.js";
import {
  type LaunchSetting,
  launchSettingsOf,
  launchSettingsProblem,
  launchWarningsProblem,
  settingsRefusal,
} from "./launch-settings.schema.js";
import type { CustodySignIn, SignInFailure } from "./launch-sign-in-gate.js";
import type { VenueFailure } from "./venue-host.js";

/**
 * The launch side of the venue host (decision 0234): it runs each launchpad's launcher inside the
 * engine under the host's timeout, gives it the launchpad's registry contracts, and refuses what it
 * builds that it cannot read or that breaks the launch's terms (decision 0235).
 */
export interface LaunchHost {
  /**
   * The launchpad's settings for a request: each it declares, with the request's value or its
   * default, an optional one the request leaves out absent. A venue that launches no token on the
   * chain is `no_launchpad`; a request's settings that do not fit, or that the launchpad does not
   * take together (decision 0280), are `bad_settings`, or the refusal the launchpad names for the
   * latter (decision 0284).
   */
  settingsOf(
    venue: string,
    chain: ChainRef,
    given: LaunchTokenRequest["venueOptions"],
  ): Result<readonly LaunchSetting[], "no_launchpad" | "bad_settings" | LaunchSettingsRefusal>;
  /**
   * Whether a launch's name, symbol, description and links fit what the launchpad's create call
   * takes, when it writes them on chain; a launchpad the host does not hold takes none.
   */
  fitsWords(venue: string, launch: WordsOfLaunch): boolean;
  /** The settings the launchpad declares; none for a venue the host does not hold. */
  launchOptions(venue: string): readonly LaunchOption[];
  /** The launchpads the host holds that launch tokens on the chain, in the order venues came. */
  launchpadsOn(chain: ChainRef): readonly string[];
  /**
   * The warnings every card of the launchpad's launches shows, by name (decision 0281); none for
   * a venue the host does not hold.
   */
  cardWarnings(venue: string): readonly string[];
  /**
   * The names of the launchpad's `account` settings that must be outside the install, which none
   * of its own wallets may be (decision 0277); none for a venue the host does not hold.
   */
  outsideOnlySettings(venue: string): readonly string[];
  /**
   * The launch fee and the first buy's output, read from the launchpad's contracts, and the values
   * it worked out for optional settings the launch leaves out, each in its canonical form. A pair
   * it does not launch against is `no_route`, and another launch it cannot quote now the
   * {@link LaunchQuoteFailure} it names (decision 0284); a launchpad that throws, times out or answers
   * outside its types is `venue_down`; a fee in another asset than the chain's coin, a first buy's
   * output that the terms do not ask for or that is nothing, or a value for a setting that is not
   * an optional one the launch left out, or that does not fit it, is `decode_mismatch`.
   */
  quote(
    launch: HostedLaunch,
    options: { readonly signal: AbortSignal },
  ): Promise<Result<LaunchQuote, VenueFailure | LaunchQuoteFailure>>;
  /**
   * Where the launchpad takes a launch's picture: `upload`, through its own API, which pins it;
   * `create_call`, written into its create call (decision 0279); `link`, as a link setting the
   * owner hosts (decision 0276). `undefined` for a venue the host does not hold.
   */
  picturePlace(venue: string): PicturePlace | undefined;
  /**
   * The most bytes of a picture a launchpad that writes it into its create call takes beside the
   * launch's words; `undefined` for any other launchpad, and 0 for one whose answer is no whole
   * number of bytes or that throws.
   */
  pictureBytesFor(venue: string, words: LaunchWords): number | undefined;
  /**
   * Uploads the launch's words and picture, within the launcher's own upload time when it declares
   * one (decision 0479); a launchpad that cannot, or uploads nothing, is `venue_down`, and an
   * upload its API refused for a reason the owner can act on is that reason. A launchpad whose
   * sign-in template the registry holds on the launch's chain gets `options.signIn` for that call
   * alone, held to the template (decision 0477); the upload ends with the first of its failures
   * (`SignInFailure`).
   */
  pin(
    launch: HostedLaunch,
    picture: UploadedPicture,
    options: { readonly signal: AbortSignal; readonly signIn?: CustodySignIn },
  ): Promise<Result<LaunchPin, "venue_down" | SignInFailure | LaunchUploadRefusal>>;
  /**
   * The launchpad's sign-in template on the chain, from the registry (decision 0477), which a
   * launch wallet's ceiling must allow; `undefined` for a launchpad whose API needs none.
   */
  signInOf(venue: string, chain: ChainRef): SignInTemplate | undefined;
  /** Where a pin stands; a launchpad that throws, times out or answers outside its type: pending. */
  pinStatus(
    venue: string,
    pin: JsonValue,
    options: { readonly signal: AbortSignal },
  ): Promise<PinStatus>;
  /**
   * The JSON ABI entry of each call only a launch wallet makes on the launchpad, such as its
   * create call, which the launch wallet's ceiling must allow (decision 0271); none for a venue
   * the host does not hold. With a launch's settings, only those its launchpad names for them
   * (decision 0480), else every one.
   */
  launchWalletCalls(venue: string, settings?: readonly LaunchSetting[]): readonly JsonValue[];
  /**
   * Whether the launchpad declares that its calls on the chain pay back what their contract rounds
   * off (decision 0476), so a launch's first buy may spend up to 1 basis point of itself less.
   */
  refundsRounding(venue: string, chain: ChainRef): boolean;
  /**
   * Builds the launch's steps and checks each one; `decode_mismatch` names the failed check, and a
   * build the launchpad refused for a reason the owner can act on is that reason (decision 0479).
   */
  build(
    launch: HostedLaunch,
    upload: LaunchUpload,
    options: { readonly signal: AbortSignal },
  ): Promise<Result<LaunchPlan, VenueFailure | LaunchBuildRefusal> | LaunchRefused>;
}

/** A launch's name, symbol and words, as the launchpad's word limits count them. */
type WordsOfLaunch = { readonly name: string; readonly symbol: string } & LaunchWords;

/** What the launch host is made from: every venue the engine may use, as the venue host is. */
export interface LaunchHostOptions {
  readonly venues: readonly Venue[];
  readonly chains: ChainRegistry;
  readonly clock: Clock;
  /** How long one quote, build or pin read may take before the launchpad counts as down. */
  readonly callTimeoutMs: number;
  /** How long one upload of the words and picture may take: 12 s when absent. */
  readonly uploadTimeoutMs?: number;
  /**
   * On each chain, the launchpads the registry lists as running a launch's first buy inside its
   * create call, with no minimum: only their launchers' `noFirstBuyMin` counts (decision 0270).
   * None when absent.
   */
  readonly unboundFirstBuys?: ReadonlyMap<ChainRef, readonly string[]>;
  /**
   * On each chain, the sign-in templates of the launchpads whose API needs the launch wallet to
   * log in, from the registry (decision 0477). None when absent.
   */
  readonly signIns?: ReadonlyMap<ChainRef, readonly SignInTemplate[]>;
}

// An upload carries a picture of up to 5 MiB, so it gets longer than a read. A launch's proposal
// answers within 15 s while its upload goes on (decision 0479).
const defaultUploadTimeoutMs = 12_000;

// The longest upload a launcher may declare: the protocol's call deadline is 30 s (decision 0479).
const uploadTimeoutMostMs = 30_000;

const uploadTimeSchema = z.int().min(1_000).max(uploadTimeoutMostMs).optional();

const isUploadTimeShaped = (ms: number | undefined): boolean =>
  uploadTimeSchema.safeParse(ms).success;

// A launchpad's settings must pass their schema, however the venue reached the host, and have
// their card lines and fitting defaults on each chain it serves; it pins with both its pin and its
// pin status, writes the picture into its create call, or takes a link to it.
function problemOf(item: HostedLauncher, chain: RegisteredChain): string | undefined {
  const { launcher } = item;
  const { launchOptions, pin, pinStatus } = launcher;
  if ((pin === undefined) !== (pinStatus === undefined)) {
    return "it gives a pin without a pin status, or a pin status without a pin.";
  }
  if (pin !== undefined && launcher.pictureBytesFor !== undefined) {
    return "it both uploads its picture and writes it into its create call.";
  }
  if (!isUploadTimeShaped(launcher.uploadTimeoutMs)) {
    return "its upload time is not a whole number of milliseconds from 1 to 30 seconds.";
  }
  // A launchpad that takes its picture as a link takes one the owner must give (decision 0276),
  // so every launch shows its picture on the card.
  const isLinked = launchOptions.some(
    (option) => option.type === "link" && option.default === undefined,
  );
  if (placeOf(launcher) === "link" && !isLinked) {
    return "it uploads nothing and declares no picture link every launch must give.";
  }
  return launchOptionsSchema.safeParse(launchOptions).success
    ? (launchSettingsProblem(launchOptions, chain) ??
        launchWarningsProblem(launcher.cardWarnings ?? []))
    : "its settings break the declaration's rules.";
}

function checked(item: HostedLauncher, chains: ChainRegistry): HostedLauncher {
  for (const chainRef of item.hosted.contracts.keys()) {
    const chain = chains.get(chainRef);
    const problem = chain.ok ? problemOf(item, chain.value) : undefined;
    if (problem !== undefined) {
      throw new BinferenceError({
        code: "venue.bad_declaration",
        message: `The launchpad ${item.hosted.venue.id} cannot be hosted: ${problem}`,
        details: { venue: item.hosted.venue.id },
      });
    }
  }
  return item;
}

function launchersOf(options: LaunchHostOptions): ReadonlyMap<string, HostedLauncher> {
  const hosted = hostVenues(options.venues, options.chains);
  const launchers = [...hosted.values()].flatMap((item) => {
    const { launcher } = item.venue;
    return launcher === undefined
      ? []
      : [[item.venue.id, checked({ hosted: item, launcher }, options.chains)] as const];
  });
  return new Map(launchers);
}

// The launchpad's sign-in template on the chain, from the registry.
function signInOn(
  parts: Pick<LaunchParts, "signIns">,
  asked: { readonly venue: string; readonly chain: ChainRef },
): SignInTemplate | undefined {
  return parts.signIns.get(asked.chain)?.find((template) => template.venue === asked.venue);
}

function contextOf(
  parts: Pick<LaunchParts, "launchers" | "chains" | "unboundFirstBuys" | "signIns">,
  launch: HostedLaunch,
): LaunchContext | undefined {
  const item = parts.launchers.get(launch.venue);
  const chain = parts.chains.get(assetRefParts(launch.pair).chain);
  const contracts = chain.ok ? item?.hosted.contracts.get(chain.value.ref) : undefined;
  if (item === undefined || !chain.ok || contracts === undefined) {
    return undefined;
  }
  const { venue: _venue, settings, description, links, ...rest } = launch;
  const options = Object.fromEntries(settings.map((setting) => [setting.name, setting.value]));
  const terms = Object.freeze({ ...rest, options: Object.freeze(options), contracts });
  const words = Object.freeze({
    ...(description === undefined ? {} : { description }),
    ...(links === undefined ? {} : { links }),
  });
  const listed = parts.unboundFirstBuys.get(chain.value.ref)?.includes(launch.venue) === true;
  const isFirstBuyUnbound = listed && item.launcher.noFirstBuyMin === true;
  const signIn = signInOn(parts, { venue: launch.venue, chain: chain.value.ref });
  return { launcher: item.launcher, chain: chain.value, terms, words, isFirstBuyUnbound, signIn };
}

/** What every method of the launch host reads: its launchpads, the registry and its timeout. */
interface LaunchParts {
  readonly launchers: ReadonlyMap<string, HostedLauncher>;
  readonly chains: ChainRegistry;
  readonly unboundFirstBuys: ReadonlyMap<ChainRef, readonly string[]>;
  readonly signIns: ReadonlyMap<ChainRef, readonly SignInTemplate[]>;
  readonly callOf: (signal: AbortSignal) => VenueCallOptions;
}

/** What one call does on a launch's launchpad, and its answer when the host cannot place it. */
interface OnLaunchpad<T> {
  readonly run: (context: LaunchContext) => Promise<T>;
  readonly missing: T;
}

// Runs the call on the launch's launchpad and chain; a launch the host cannot place is `missing`.
async function onLaunchpad<T>(
  parts: LaunchParts,
  launch: HostedLaunch,
  call: OnLaunchpad<T>,
): Promise<T> {
  const context = contextOf(parts, launch);
  return context === undefined ? call.missing : await call.run(context);
}

async function readPin(
  parts: LaunchParts,
  asked: { readonly venue: string; readonly pin: JsonValue },
  signal: AbortSignal,
): Promise<PinStatus> {
  const { venue, pin } = asked;
  const launcher = parts.launchers.get(venue)?.launcher;
  if (launcher?.pinStatus === undefined) {
    return "pending";
  }
  const answer = await callVenue(
    async (stop) => launcher.pinStatus?.(pin, { signal: stop }),
    parts.callOf(signal),
  );
  const status = answer.ok ? pinStatusSchema.safeParse(answer.value) : undefined;
  return status?.success === true ? status.data : "pending";
}

function settingsOn(
  parts: LaunchParts,
  asked: {
    readonly venue: string;
    readonly chainRef: ChainRef;
    readonly given: LaunchTokenRequest["venueOptions"];
  },
): Result<readonly LaunchSetting[], "no_launchpad" | "bad_settings" | LaunchSettingsRefusal> {
  const { venue, chainRef, given } = asked;
  const item = parts.launchers.get(venue);
  const chain = parts.chains.get(chainRef);
  if (item === undefined || !chain.ok || !item.hosted.contracts.has(chainRef)) {
    return err("no_launchpad");
  }
  const settings = launchSettingsOf(item.launcher.launchOptions, given, chain.value);
  const options = settings.ok
    ? Object.fromEntries(settings.value.map((setting) => [setting.name, setting.value]))
    : {};
  const refusal = settings.ok ? settingsRefusal(item.launcher, options) : undefined;
  return refusal === undefined ? settings : err(refusal);
}

/**
 * Creates the {@link LaunchHost} over every venue the engine may use, checked against the chain
 * registry as the venue host checks them. A launchpad whose settings have no card line in every
 * language, or a default that does not fit, is a fault: the engine refuses to start.
 */
export function createLaunchHost(options: LaunchHostOptions): LaunchHost {
  const { chains, clock, callTimeoutMs } = options;
  const uploadTimeoutMs = options.uploadTimeoutMs ?? defaultUploadTimeoutMs;
  const callOf = (signal: AbortSignal): VenueCallOptions => ({
    clock,
    signal,
    timeoutMs: callTimeoutMs,
  });
  const unboundFirstBuys = options.unboundFirstBuys ?? new Map();
  const signIns = options.signIns ?? new Map();
  const launchers = launchersOf(options);
  const parts: LaunchParts = { launchers, chains, callOf, unboundFirstBuys, signIns };
  return {
    settingsOf: (venue, chainRef, given) => settingsOn(parts, { venue, chainRef, given }),
    ...declarationsOf(parts.launchers),
    async quote(launch, { signal }) {
      signal.throwIfAborted();
      const run = async (context: LaunchContext) => quoteLaunch(context, callOf(signal));
      return onLaunchpad(parts, launch, { run, missing: err("no_route") });
    },
    async pin(launch, picture, { signal, signIn }) {
      signal.throwIfAborted();
      const declared = launchers.get(launch.venue)?.launcher.uploadTimeoutMs;
      const upload = { ...callOf(signal), timeoutMs: declared ?? uploadTimeoutMs };
      const ask = { picture, ...(signIn === undefined ? {} : { signIn }) };
      const run = async (context: LaunchContext) => pinLaunch(context, ask, upload);
      return onLaunchpad(parts, launch, { run, missing: err("venue_down") });
    },
    signInOf: (venue, chain) => signInOn(parts, { venue, chain }),
    async pinStatus(venue, pin, { signal }) {
      signal.throwIfAborted();
      return readPin(parts, { venue, pin }, signal);
    },
    async build(launch, upload, { signal }) {
      signal.throwIfAborted();
      const run = async (context: LaunchContext) => buildLaunch(context, upload, callOf(signal));
      return onLaunchpad(parts, launch, { run, missing: err("no_route") });
    },
  };
}
