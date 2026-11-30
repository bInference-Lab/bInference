import type { LaunchQuote, TxDraft } from "@binference/chain";
import { err, ok, type Result } from "@binference/core";
import type { IntentSnapshot } from "../intents/create-stored-intents.js";
import type { ReasonNamed } from "../intents/event-cause.schema.js";
import { planDocument } from "../intents/intent-documents.schema.js";
import type { QuoteFailure } from "../intents/intent-reason.js";
import { type TokenLaunchQuote, tokenLaunchQuoteDocument } from "../intents/token-launch-quote.js";
import type { PolicyPass } from "../policy/check-policy.js";
import { throwIfLeaseLost } from "../records/lease-lost.js";
import { minOutFloor } from "../venues/build-checks.js";
import type { LaunchPlan } from "../venues/launch-calls.js";
import type { LaunchSetting } from "../venues/launch-settings.schema.js";
import { advanceIntent } from "./advance-intent.js";
import { followLaunchPin } from "./follow-launch-pin.js";
import { pinWaitOf, toldIfEnded } from "./launch-ending.js";
import { writtenPictureFit } from "./launch-image.js";
import { isLapsing } from "./launch-lapse.js";
import { type LaunchRun, withBuiltSettings } from "./launch-run.js";
import {
  type PictureStep,
  pictureStepOf,
  type ReadPicture,
  readOwnPicture,
} from "./launch-upload.js";
import { hostedLaunchOf, namesOwnWallet } from "./resolve-launch.js";

// A checked launch's upload, build and first follow toward its card (decisions 0234 and 0237),
// which run on the upload's own signal past the proposal's answer (decision 0479).

/** A quote failure a launch ends on, with what its words name. */
export interface QuoteEnd {
  readonly reason: QuoteFailure;
  readonly named: ReasonNamed;
}

/** Ends a launch before its quote is stored, with why, and what its words name when it says. */
export async function failQuote(
  run: LaunchRun,
  snapshot: IntentSnapshot,
  failure: QuoteFailure | QuoteEnd,
): Promise<IntentSnapshot> {
  if (typeof failure === "string") {
    return advanceIntent(run.parts, snapshot, {
      trigger: { type: "quote_failed", reason: failure },
    });
  }
  const trigger = { type: "quote_failed", reason: failure.reason } as const;
  return advanceIntent(run.parts, snapshot, { trigger, named: failure.named });
}

/** What the upload stage reads: the checked intent, its launchpad's quote and the policy's pass. */
export interface Quoted {
  readonly checked: IntentSnapshot;
  readonly quote: LaunchQuote;
  readonly pass: PolicyPass;
}

// The first buy's terms: its spend, the quote's output, that less the slippage the policy allows
// for a token no registry lists, and the owner's dollar value when the caps counted it (decision
// 0478).
function firstBuyOf(run: LaunchRun, quoted: Pick<Quoted, "quote" | "pass">) {
  const { firstBuy, firstBuyUsdMicros: ownerUsdMicros } = run.resolved.request;
  const expectedOut = quoted.quote.firstBuyOut;
  if (firstBuy === undefined || expectedOut === undefined) {
    return undefined;
  }
  const minOut = minOutFloor(expectedOut, run.resolved.settings.limits.slippageOtherBps);
  const isValued = quoted.pass.figures?.isOwnerValued === true && ownerUsdMicros !== undefined;
  return { spend: firstBuy, expectedOut, minOut, ...(isValued ? { ownerUsdMicros } : {}) };
}

/** What the launch stores once built: its quote document and its plan's drafts. */
interface Built {
  readonly quote: TokenLaunchQuote;
  readonly drafts: readonly TxDraft[];
}

/**
 * Whether a setting the launchpad worked out, or the request gave, names one of the install's own
 * wallets where the launchpad pays only on a claim (decision 0277).
 */
export async function namesOwnWalletIn(
  run: LaunchRun,
  settings: readonly LaunchSetting[],
): Promise<boolean> {
  const { options, resolved, signal } = run;
  return namesOwnWallet(options, { request: resolved.request, settings, signal });
}

// The launch's quote as its card shows it, from its quote, its checked build and its upload.
function builtQuoteOf(
  run: LaunchRun,
  built: {
    readonly quoted: Quoted;
    readonly plan: LaunchPlan;
    readonly kept: PictureStep["kept"];
    readonly settings: readonly LaunchSetting[];
  },
): TokenLaunchQuote {
  const { quoted, plan, kept, settings } = built;
  const { options, resolved } = run;
  const { venue } = resolved.request;
  const firstBuy = firstBuyOf(run, quoted);
  const nowMs = options.clock.now();
  const unbound = plan.isFirstBuyUnbound === true ? { isUnbound: true as const } : {};
  const warnings = options.launch.host.cardWarnings(venue);
  const { lapsesAtMs } = plan.launch;
  return {
    venue,
    settings,
    token: plan.launch.token,
    tokenDecimals: quoted.quote.tokenDecimals,
    fee: quoted.quote.fee,
    ...(firstBuy === undefined ? {} : { firstBuy: { ...firstBuy, ...unbound } }),
    ...kept,
    pinWaitUntilMs: nowMs + (kept.pin === undefined ? 0 : pinWaitOf(options)),
    quotedAtMs: nowMs,
    ...(lapsesAtMs === undefined ? {} : { lapsesAtMs }),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

// The launch is built against what its picture step gave, and waits for its pin only when it
// uploaded (decisions 0234, 0276 and 0279).
async function pinAndBuild(
  run: LaunchRun,
  quoted: Quoted,
  picture: ReadPicture | undefined,
): Promise<Result<Built, QuoteFailure>> {
  const { options, resolved, signal } = run;
  const pictured = await pictureStepOf(run, { picture, intent: quoted.checked.record.id });
  if (!pictured.ok) {
    return pictured;
  }
  const firstBuy = firstBuyOf(run, quoted);
  const minOut = firstBuy === undefined ? {} : { minOutBase: firstBuy.minOut };
  const plan = await options.launch.host.build(
    hostedLaunchOf(resolved),
    { quote: quoted.quote, ...pictured.value.build, ...minOut },
    { signal },
  );
  if (!plan.ok) {
    return err(plan.error);
  }
  // A signed create call too close to its lapse for a tap is never shown (decision 0479).
  if (isLapsing(plan.value.launch.lapsesAtMs, options.clock.now())) {
    return err("create_lapsing");
  }
  const settings = withBuiltSettings(run, plan.value.settings ?? []);
  if (await namesOwnWalletIn(run, settings)) {
    return err("own_wallet_recipient");
  }
  const quote = builtQuoteOf(run, {
    quoted,
    plan: plan.value,
    kept: pictured.value.kept,
    settings,
  });
  return ok({ quote, drafts: plan.value.steps.map((step) => step.draft) });
}

// The launch is uploaded with its words, pinned and built on, and waits in `quoted` for its pin.
async function uploadAndBuild(
  run: LaunchRun,
  quoted: Quoted,
  picture: ReadPicture | undefined,
): Promise<IntentSnapshot> {
  const built = await pinAndBuild(run, quoted, picture);
  if (!built.ok) {
    return failQuote(run, quoted.checked, built.error);
  }
  const { quote, drafts } = built.value;
  const { figures } = quoted.pass;
  const fields = {
    quote: tokenLaunchQuoteDocument.encode(quote),
    plan: planDocument.encode(drafts),
    ...(figures === undefined ? {} : { valueUsdMicros: figures.valueUsdMicros }),
  };
  const trigger = { type: "quote_built", quote: { quotedAtMs: quote.quotedAtMs } } as const;
  return advanceIntent(run.parts, quoted.checked, { trigger, fields });
}

// How long the end of a launch whose upload a fault or a stop cut short may take.
const loseTimeoutMs = 5_000;

// A fault or a stop once the upload began ends the launch `upload_lost` at once, with the
// owner's notice (decision 0237), on a signal of its own: the proposal's may be the one that
// stopped. If this fails too, the startup's repair or the pin follow ends it.
async function loseUpload(run: LaunchRun, checked: IntentSnapshot): Promise<void> {
  const signal = AbortSignal.timeout(loseTimeoutMs);
  const now = await run.options.stored.snapshot(checked.record.id, { signal });
  if (now?.record.state !== "checked") {
    return;
  }
  const trigger = { type: "quote_failed", reason: "upload_lost" } as const;
  toldIfEnded(run.options, await advanceIntent({ ...run.parts, signal }, now, { trigger }));
}

// The picture a launch reads, once, from the owner's upload: none for a launchpad that takes a link
// (decision 0276). One a launchpad writes into its create call must fit beside the words and tell
// its size, at most 1,024 pixels each way (decision 0279).
async function pictureOf(run: LaunchRun): Promise<Result<ReadPicture | undefined, QuoteFailure>> {
  const { options, resolved, credential, signal } = run;
  const { request } = resolved;
  const { host } = options.launch;
  const place = host.picturePlace(request.venue);
  if (place === "link") {
    return ok(undefined);
  }
  const asked = { upload: request.image, credential };
  const picture = await readOwnPicture(options, asked, signal);
  if (picture === undefined) {
    return err("image_unreadable");
  }
  if (place !== "create_call") {
    return ok(picture);
  }
  const fit = writtenPictureFit(picture.image, host.pictureBytesFor(request.venue, request) ?? 0);
  if (fit === "unsized") {
    return err("image_unreadable");
  }
  return fit === "too_large" ? err("picture_too_large") : ok(picture);
}

// Once its upload begins, the owner hears of any end before the pin wait (decision 0237). A lost
// lease ends nothing: the install's next holder repairs the launch (decision 0436).
async function upload(run: LaunchRun, quoted: Quoted): Promise<IntentSnapshot> {
  const picture = await pictureOf(run);
  if (!picture.ok) {
    return failQuote(run, quoted.checked, picture.error);
  }
  try {
    return toldIfEnded(run.options, await uploadAndBuild(run, quoted, picture.value));
  } catch (fault) {
    throwIfLeaseLost(fault);
    await loseUpload(run, quoted.checked).catch(() => undefined);
    throw fault;
  }
}

/**
 * Uploads a checked launch, builds it and follows it toward its card, on the run's signal: it
 * waits in `quoted` for its pin, or goes on to its card, or ends with why (decisions 0234, 0237
 * and 0479). A first follow that fails leaves the launch where it got to, and the timer follows it
 * on; a lost lease throws on.
 */
export async function uploadAndFollow(run: LaunchRun, quoted: Quoted): Promise<IntentSnapshot> {
  const uploaded = await upload(run, quoted);
  if (uploaded.record.state !== "quoted") {
    return uploaded;
  }
  const { options, signal } = run;
  return followLaunchPin(options, uploaded, { signal }).catch(async (fault: Error["cause"]) => {
    throwIfLeaseLost(fault);
    const now = await options.stored
      .snapshot(uploaded.record.id, { signal })
      .catch(() => undefined);
    return now ?? uploaded;
  });
}
