import type { AssetRef, ChainRef } from "@binference/chain";
import type { ProtocolClient } from "@binference/client";
import { baseUnitsOf, reasonText } from "@binference/i18n";
import { readFileBytes } from "@binference/platform";
import {
  imageTypeOf,
  type IntentView,
  type LaunchTokenRequest,
  maxImageBytes,
  noUploadImage,
  type TokenLinks,
} from "@binference/protocol";
import { z } from "zod";
import { usdSchema } from "../config/schema/value-formats.schema.js";
import type { ExitCode, StepOutcome } from "../program/cli-output.js";
import type { CommandRun } from "../program/command-run.js";
import type { LaunchFlags } from "../program/launch-flags.schema.js";
import { loadHostConfig } from "../program/load-host-config.js";
import { withAgent } from "./agent-choice.js";
import { runCardAnswer } from "./card-answer-command.js";
import { useConfigRoute } from "./config-route.js";
import { countsOwnerValue, untilCard, watchIntentMoves } from "./launch-wait.js";
import { viewAmountText } from "./view-amount-text.js";
import {
  chainOf,
  coinOf,
  type FoundAsset,
  foundAsset,
  type RequestContext,
} from "./webhook-create-command.js";

// An upload goes to the engine's own HTTP listener on this machine, within the ticket's 2 minutes.
const uploadTimeoutMs = 30_000;
const uploadAnswerSchema = z.object({ upload: z.string().min(1) });

/** The launchpad settings `--set` gave, by name. */
type LaunchSettings = Readonly<Record<string, string | number | boolean>>;

function refused(run: CommandRun, key: string, values: Readonly<Record<string, string>> = {}) {
  run.output.fail({ code: "cli.bad_value", key, values });
  return { ok: false, code: 1 } as const;
}

// A launchpad setting as `--set name=value` types it: a whole number, `true` or `false`, else the
// text; `undefined` for one with no `=` or no name.
function launchSettingOf(set: string): readonly [string, string | number | boolean] | undefined {
  const at = set.indexOf("=");
  const name = set.slice(0, at);
  const value = set.slice(at + 1);
  if (at < 1) {
    return undefined;
  }
  if (/^\d{1,15}$/.test(value)) {
    return [name, Number(value)];
  }
  return value === "true" || value === "false" ? [name, value === "true"] : [name, value];
}

function settingsOf(
  run: CommandRun,
  sets: readonly string[],
): StepOutcome<LaunchSettings | undefined> {
  const settings = sets.map(launchSettingOf);
  const bad = sets.find((_set, index) => settings[index] === undefined);
  if (bad !== undefined) {
    return refused(run, "launch.badSet", { set: bad });
  }
  const named = settings.flatMap((setting) => (setting === undefined ? [] : [setting]));
  return { ok: true, value: named.length === 0 ? undefined : Object.fromEntries(named) };
}

// The picture's bytes, uploaded as the console uploads one: `upload/start`, then the bytes to the
// ticket's path on the engine's HTTP listener, held for this command's credential.
async function uploadedPicture(
  context: RequestContext,
  file: string,
): Promise<StepOutcome<string>> {
  const { run, client, signal } = context;
  const read = await readFileBytes(file, { maxBytes: maxImageBytes, signal });
  const bytes = read.ok ? read.value : undefined;
  const contentType = bytes === undefined ? undefined : imageTypeOf(bytes);
  if (bytes === undefined || contentType === undefined) {
    return refused(run, "launch.badPicture", { file });
  }
  const loaded = await loadHostConfig(run.host, signal);
  if (!loaded.ok) {
    return refused(run, "launch.noUpload", { file });
  }
  const plan = { contentType, bytes: bytes.byteLength };
  const { url } = await client.call("upload/start", plan, { signal });
  // A command's requests go out only by a route it puts in force: none refuses every request,
  // the engine's own listener on this machine too.
  await useConfigRoute(run.host, signal);
  const posted = await run.host.http.request({
    method: "POST",
    url: `http://127.0.0.1:${String(loaded.config.engine.port)}${url}`,
    headers: { "content-type": contentType },
    bodyBytes: new Uint8Array(bytes),
    signal: AbortSignal.any([signal, AbortSignal.timeout(uploadTimeoutMs)]),
  });
  // The listener answers 201 with the upload's id (protocol spec, section 2.1).
  const upload = posted.status === 201 ? uploadOf(posted.body) : undefined;
  return upload === undefined
    ? refused(run, "launch.noUpload", { file })
    : { ok: true, value: upload };
}

// The upload's id from the engine's answer; an answer that is no JSON, or not its shape, has none.
function uploadOf(body: string): string | undefined {
  try {
    const answer = uploadAnswerSchema.safeParse(JSON.parse(body));
    return answer.success ? answer.data.upload : undefined;
  } catch {
    return undefined;
  }
}

// The pair, the chain's coin unless the owner named a token, found on the wallet's chain.
async function pairOf(
  context: RequestContext,
  options: LaunchFlags,
  chain: ChainRef,
): Promise<StepOutcome<FoundAsset>> {
  if (options.pair !== undefined) {
    return foundAsset(context, { chain, agent: context.agent, query: options.pair });
  }
  const coin = coinOf(chain);
  return coin === undefined ? refused(context.run, "launch.noPair") : { ok: true, value: coin };
}

// The owner's dollar value of the first buy (decision 0478), which comes with a first buy alone.
function ownerValueOf(run: CommandRun, options: LaunchFlags): StepOutcome<bigint | undefined> {
  const { firstBuy, firstBuyUsd } = options;
  if (firstBuyUsd === undefined) {
    return { ok: true, value: undefined };
  }
  const usd = usdSchema.safeParse(firstBuyUsd);
  return firstBuy === undefined || !usd.success || usd.data === 0n
    ? refused(run, "launch.badFirstBuyUsd", { value: firstBuyUsd })
    : { ok: true, value: usd.data };
}

// The first buy in the pair's decimals, with the owner's dollar value of it.
function firstBuyOf(
  run: CommandRun,
  options: LaunchFlags,
  pair: FoundAsset,
): StepOutcome<Pick<LaunchTokenRequest, "firstBuy" | "firstBuyUsdMicros">> {
  const { firstBuy } = options;
  const usd = ownerValueOf(run, options);
  if (!usd.ok || firstBuy === undefined) {
    return usd.ok ? { ok: true, value: {} } : usd;
  }
  const base = pair.decimals === undefined ? undefined : baseUnitsOf(firstBuy, pair.decimals);
  if (base === undefined || base === 0n) {
    return refused(run, "launch.badFirstBuy", { value: firstBuy });
  }
  const value = usd.value === undefined ? {} : { firstBuyUsdMicros: usd.value };
  return { ok: true, value: { firstBuy: { asset: pair.asset, base }, ...value } };
}

function linksOf(options: LaunchFlags): TokenLinks | undefined {
  const { website, x, telegram } = options;
  const links = {
    ...(website === undefined ? {} : { website }),
    ...(x === undefined ? {} : { x }),
    ...(telegram === undefined ? {} : { telegram }),
  };
  return Object.keys(links).length === 0 ? undefined : links;
}

/** What a launch request is made of beside the flags: the found pair, the picture and settings. */
interface LaunchParts {
  readonly pair: AssetRef;
  readonly image: string;
  readonly bought: Pick<LaunchTokenRequest, "firstBuy" | "firstBuyUsdMicros">;
  readonly settings: LaunchSettings | undefined;
}

// The owner's launch request from the flags and what the command found and uploaded.
function launchRequestOf(
  context: Pick<RequestContext, "agent"> & { readonly reason: string },
  options: LaunchFlags,
  parts: LaunchParts,
): LaunchTokenRequest {
  const { wallet, venue, name, symbol, description } = options;
  const links = linksOf(options);
  return {
    kind: "launchToken",
    agent: context.agent,
    ...(wallet === undefined ? {} : { wallet }),
    reason: context.reason,
    venue,
    name,
    symbol,
    image: parts.image,
    pairWith: parts.pair,
    ...parts.bought,
    ...(description === undefined ? {} : { description }),
    ...(links === undefined ? {} : { links }),
    ...(parts.settings === undefined ? {} : { venueOptions: parts.settings }),
  };
}

async function requestOf(
  context: RequestContext,
  options: LaunchFlags,
): Promise<StepOutcome<LaunchTokenRequest>> {
  const { run } = context;
  const chain = await chainOf(context, options);
  const pair = chain.ok ? await pairOf(context, options, chain.value) : chain;
  if (!pair.ok) {
    return pair;
  }
  const bought = firstBuyOf(run, options, pair.value);
  if (!bought.ok) {
    return bought;
  }
  const settings = settingsOf(run, options.sets);
  if (!settings.ok) {
    return settings;
  }
  const image =
    options.picture === undefined
      ? { ok: true as const, value: noUploadImage }
      : await uploadedPicture(context, options.picture);
  if (!image.ok) {
    return image;
  }
  const reason = run.formatter.message("cli.launch.reason");
  const parts = {
    pair: pair.value.asset,
    image: image.value,
    bought: bought.value,
    settings: settings.value,
  };
  return { ok: true, value: launchRequestOf({ ...context, reason }, options, parts) };
}

// A launch that ended before its card: its reason's words, else its code, else its state, and the
// most a first buy can spend when its launchpad would cap it (decision 0480). A pair binference
// cannot price names the terminal's next step (decision 0478): the owner's value, or, once given,
// the coin's price the fee still needs.
function reportEnded(run: CommandRun, view: IntentView, options: LaunchFlags): ExitCode {
  const reason = view.outcome?.reason;
  const { intent } = view;
  if (reason === "no_price") {
    const key = options.firstBuyUsd === undefined ? "launch.endedNoPrice" : "launch.endedUnpriced";
    run.output.explain(key, { intent });
    return 1;
  }
  const words = reason === undefined ? undefined : reasonText(run.formatter, reason);
  run.output.explain("launch.ended", { intent, reason: words ?? reason ?? view.state });
  const most = view.outcome?.firstBuyMost;
  if (most !== undefined) {
    run.output.explain("launch.firstBuyMost", {
      amount: viewAmountText(run.formatter, view, most),
    });
  }
  return 1;
}

// The launch from its proposal to its card or its end, on the agent's connection: the topic is
// watched first, so no move after the proposal is missed. The owner's value the card does not count
// gets its line (decision 0478).
async function proposeAndFollow(
  context: RequestContext,
  options: LaunchFlags,
  request: LaunchTokenRequest,
): Promise<IntentView> {
  const { run, client, signal } = context;
  const moves = watchIntentMoves(client);
  try {
    const view = await client.call("intent/propose", request, { signal });
    const followed = await untilCard(run, { client, moves, venue: options.venue, view }, signal);
    const isCard = followed.state === "awaiting_confirmation";
    const isUnused =
      isCard &&
      options.firstBuyUsd !== undefined &&
      !(await countsOwnerValue(client, followed.intent, signal));
    if (isUnused) {
      run.output.say("launch.valueUnused", {});
    }
    return followed;
  } finally {
    moves.close();
  }
}

/**
 * `binference launch --venue <launchpad> --name <text> --symbol <text>`: the owner's token launch
 * from the terminal (decision 0236), through `intent/propose` as the owner, with the picture file
 * uploaded to the engine for this command's credential, the pair found by `asset/search` on the
 * chain of the agent's wallet (its coin when `--pair` is left out), the first buy in the pair's
 * decimals and `--first-buy-usd`, the owner's dollar value of it, which the caps count only when
 * binference has no USD price for the pair (decision 0478). It follows the launch through its
 * upload and pin with one line each, then shows the launch's card and asks to confirm it as
 * `binference confirm` does; with `--yes` it confirms without the question, and with `--json` alone
 * it leaves the card open for `binference confirm`. A launch that ends before its card prints why
 * and its next step, and exits 1.
 */
export async function runLaunch(run: CommandRun, options: LaunchFlags): Promise<ExitCode> {
  const held: { view?: IntentView } = {};
  const code = await withAgent(
    run,
    options.agent,
    async (client: ProtocolClient, agent, signal) => {
      const context = { run, client, signal, agent };
      const request = await requestOf(context, options);
      if (!request.ok) {
        return request.code;
      }
      held.view = await proposeAndFollow(context, options, request.value);
      return 0;
    },
  );
  const { view } = held;
  if (view === undefined) {
    return code;
  }
  run.output.json({ intent: view.intent, state: view.state });
  if (view.state !== "awaiting_confirmation") {
    return reportEnded(run, view, options);
  }
  if (!options.yes && (run.host.prompter === undefined || options.json)) {
    run.output.say("launch.confirmLater", { intent: view.intent });
    return 0;
  }
  return runCardAnswer(run, { name: "confirm", options, intent: view.intent });
}
