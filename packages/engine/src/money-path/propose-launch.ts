import type { LaunchQuote } from "@binference/chain";
import { err, type Id, ok, type Result } from "@binference/core";
import type { LaunchTokenRequest, ProtocolErrorCode } from "@binference/protocol";
import type { IntentSnapshot } from "../intents/create-stored-intents.js";
import { statesBeforeSigning } from "../intents/transition-table.js";
import type { PolicyVerdict } from "../policy/check-policy.js";
import { advanceIntent } from "./advance-intent.js";
import { answerWithin } from "./answer-within.js";
import type { Proposer } from "./create-money-path.js";
import { isCeilingLacking } from "./launch-ceiling-check.js";
import { launchSubjectOf } from "./launch-policy.js";
import { type LaunchRun, quotedRunOf } from "./launch-run.js";
import { liveIntentsIn } from "./live-intents.js";
import { policyFactsOf } from "./policy-facts-of.js";
import { type LaunchPathOptions, resolveLaunch } from "./resolve-launch.js";
import { nativeAssetOf } from "./resolve-proposal.js";
import { startProposal, storeProposed } from "./store-proposed.js";
import { failQuote, namesOwnWalletIn, type QuoteEnd, uploadAndFollow } from "./upload-launch.js";

/** The owner's launch proposal, and the credential the owner proposed with. */
export interface LaunchProposal {
  readonly request: LaunchTokenRequest;
  readonly proposer: Proposer;
  /** Absent, no upload is the proposer's and the launch reads no picture. */
  readonly credential: string | undefined;
  /** The launch draft whose Start proposed it, which the stored launch keeps (decision 0288). */
  readonly draftRef?: string;
}

// The policy judges the launch with its fee once the launchpad quoted it (decision 0234).
async function policyVerdict(
  run: LaunchRun,
  status: IntentSnapshot["stored"]["status"],
  quote: Result<LaunchQuote, string> | undefined,
): Promise<PolicyVerdict> {
  const { resolved, options, signal } = run;
  const { request, chain, settings, facts } = resolved;
  const fee = quote?.ok === true ? quote.value.fee : undefined;
  const policyFacts = policyFactsOf({
    settings,
    wallet: facts,
    chain: chain.ref,
    chains: options.chains,
    nativeAsset: nativeAssetOf(chain),
    nowMs: options.clock.now(),
  });
  return options.policy.check(launchSubjectOf(request, fee, status), policyFacts, { signal });
}

// How long after it began a launch's proposal answers at the latest, while its upload goes on:
// half the protocol's 30 s call deadline (decision 0479).
const answerWithinMs = 15_000;

// A paper launch is refused by the policy with nothing read; a live one is quoted first, so the
// A launchpad that would take less of the first buy than it spends, as a cap per wallet does, never
// gets the upload: the owner is told the most it would take, in the first buy's asset, and the
// amount is never shrunk (decision 0480).
function cappedOf(run: LaunchRun, quote: LaunchQuote): QuoteEnd | undefined {
  const spend = run.resolved.request.firstBuy;
  const most = quote.firstBuyMost;
  return most === undefined || spend === undefined
    ? undefined
    : { reason: "first_buy_capped", named: { firstBuyMost: { asset: spend.asset, base: most } } };
}

// policy judges its fee too, and then runs from the launch wallet alone (decision 0234).
async function runLaunch(given: LaunchRun, proposed: IntentSnapshot): Promise<IntentSnapshot> {
  const { run, quote } = await quotedRunOf(given);
  const { resolved, options, signal } = run;
  const verdict = await policyVerdict(run, proposed.stored.status, quote);
  if (!verdict.ok) {
    const refused = { type: "policy_refused", reason: verdict.error } as const;
    return advanceIntent(run.parts, proposed, { trigger: refused });
  }
  const checked = await advanceIntent(run.parts, proposed, { trigger: { type: "policy_passed" } });
  if (checked.record.state !== "checked") {
    return checked;
  }
  if (!resolved.isLaunchWallet || quote === undefined) {
    return failQuote(run, checked, "needs_launch_wallet");
  }
  if (!quote.ok) {
    return failQuote(run, checked, quote.error);
  }
  const capped = cappedOf(run, quote.value);
  if (capped !== undefined) {
    return failQuote(run, checked, capped);
  }
  if (await isCeilingLacking(run)) {
    return failQuote(run, checked, "ceiling_lacks_call");
  }
  if (await namesOwnWalletIn(run, run.resolved.launchSettings)) {
    return failQuote(run, checked, "own_wallet_recipient");
  }
  // The upload, its build and the first follow go on past the proposal's answer, on a signal of
  // their own, so the answer comes well inside the call's 30 s (decision 0479).
  const quoted = { checked, quote: quote.value, pass: verdict.value };
  const going = options.launch.uploads.run(async (own) =>
    uploadAndFollow({ ...run, signal: own, parts: { ...run.parts, signal: own } }, quoted),
  );
  const withinMs = run.startedAtMs + answerWithinMs - options.clock.now();
  return answerWithin(going, { clock: options.clock, withinMs }, async () => {
    const now = await options.stored.snapshot(checked.record.id, { signal });
    return now ?? checked;
  });
}

/**
 * Whether a launch of the agent is under way, from its proposal until it is signed or ends: one
 * launch of an agent runs at a time, so each proposal's upload waits for the last to settle
 * (decision 0240).
 */
export async function hasLaunchUnderWay(
  options: LaunchPathOptions,
  agentId: Id<"agt">,
  signal: AbortSignal,
): Promise<boolean> {
  const query = { states: statesBeforeSigning, agentId };
  const live = await liveIntentsIn(options.stored, query, signal);
  return live.some((record) => record.kind === "launchToken");
}

/**
 * Proposes the owner's token launch (decision 0234): it is resolved and stored, refused by the
 * policy in paper mode, and else quoted by its launchpad, judged by the policy, checked to run
 * from the agent's launch wallet, its picture read from an upload the proposer made (decision
 * 0236), uploaded and pinned, and built. While another launch of the agent is under way, before
 * it is signed or ends, it is `intent.launch_waiting` and nothing is stored (decision 0240). It
 * answers once the launch waits in `quoted` for its pin, or has passed it to its card, or ended,
 * or 15 seconds after it began, its upload then going on on a signal of its own (decision 0479).
 */
export async function proposeLaunch(
  options: LaunchPathOptions,
  call: LaunchProposal,
  signal: AbortSignal,
): Promise<Result<IntentSnapshot, ProtocolErrorCode>> {
  const { request, proposer, credential } = call;
  const started = await startProposal(options, call, signal);
  if (!started.ok) {
    return started;
  }
  const { machine, settings, proposal, step } = started.value;
  if (await hasLaunchUnderWay(options, settings.agent.id, signal)) {
    return err("intent.launch_waiting");
  }
  const resolving = { request, settings, isPaper: proposal.isPaper, signal };
  const resolved = await resolveLaunch(options, resolving);
  if (!resolved.ok) {
    return resolved;
  }
  const draft = call.draftRef === undefined ? {} : { draftRef: call.draftRef };
  const intent = { request, proposer, step, wallet: resolved.value.wallet, assets: {}, ...draft };
  const created = await storeProposed(options, intent, signal);
  const parts = { stored: options.stored, machine, signal };
  const startedAtMs = options.clock.now();
  const run = { options, parts, resolved: resolved.value, credential, signal, startedAtMs };
  return ok(await runLaunch(run, created));
}
