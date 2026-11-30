import { err, type Result } from "@binference/core";
import type { LaunchTokenRequest, ProtocolErrorCode } from "@binference/protocol";
import type { LaunchRuns } from "../launches/launch-runs.js";
import { checkLaunchDraft } from "./check-launch-draft.js";
import type { MoneyPath, Proposer } from "./create-money-path.js";
import type { PinFollow } from "./follow-launch-pin.js";
import { followLaunchPins } from "./follow-launch-pins.js";
import { type LaunchProposal, proposeLaunch } from "./propose-launch.js";
import type { LaunchPathOptions, ResolvedLaunch } from "./resolve-launch.js";

/** The money path with token launches (decision 0234), and the pin follow that moves them. */
export interface LaunchingMoneyPath extends MoneyPath {
  /**
   * Follows every live token launch on its way from its upload to its card (decisions 0234,
   * 0237), and answers how many it moved on or ended.
   */
  followPins(follow: PinFollow): Promise<number>;
  /**
   * Checks the agent's launch draft as a proposal is checked, storing nothing (decision 0285);
   * without launch options no launch resolves, and the draft is `quote.no_route`.
   */
  checkDraft(
    request: LaunchTokenRequest,
    signal: AbortSignal,
  ): Promise<Result<ResolvedLaunch, ProtocolErrorCode>>;
  /**
   * The launches whose upload goes on past their proposal's answer (decision 0479): an engine
   * stop closes them; without launch options there are none.
   */
  readonly uploads: Pick<LaunchRuns, "idle" | "close">;
}

// No launch runs without launch options, so none goes on past its answer.
const noUploads: Pick<LaunchRuns, "idle" | "close"> = {
  idle: async () => Promise.resolve(),
  close: async () => Promise.resolve(),
};

// The owner's launch as its path takes it: the credential whose uploads it reads, and the draft
// whose Start proposed it, when one did.
function launchProposalOf(
  request: LaunchTokenRequest,
  proposer: Proposer,
  call: { readonly credential?: string; readonly draftRef?: string },
): LaunchProposal {
  const draft = call.draftRef === undefined ? {} : { draftRef: call.draftRef };
  return { request, proposer, credential: call.credential, ...draft };
}

/**
 * The money path with a token launch's own path (decision 0234): a launch request takes it, and
 * every other request, a fill among them, the money path's. Only the owner starts a launch: one
 * the agent runtime or an MCP client proposes is `intent.owner_only` before anything is read,
 * stored or uploaded (decision 0236). Without launch options an owner's launch stays on the money
 * path, which answers it as no route, and no pin is followed.
 */
export function withLaunches(
  path: MoneyPath,
  launch: LaunchPathOptions | undefined,
): LaunchingMoneyPath {
  return {
    propose: async (request, proposer, call) => {
      if (request.kind !== "launchToken" || call.fill !== undefined) {
        return path.propose(request, proposer, call);
      }
      if (proposer.role !== "owner") {
        return err("intent.owner_only");
      }
      return launch === undefined
        ? path.propose(request, proposer, call)
        : proposeLaunch(launch, launchProposalOf(request, proposer, call), call.signal);
    },
    followPins: async (call) => (launch === undefined ? 0 : followLaunchPins(launch, call)),
    checkDraft: async (request, signal) =>
      launch === undefined ? err("quote.no_route") : checkLaunchDraft(launch, request, signal),
    uploads: launch?.launch.uploads ?? noUploads,
  };
}
