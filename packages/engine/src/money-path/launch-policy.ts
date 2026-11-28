import type { Amount } from "@binference/chain";
import type { LaunchTokenRequest } from "@binference/protocol";
import type { PolicySubject } from "../policy/policy-rules.js";

/**
 * What the policy judges of a token launch (decision 0234): what leaves the launch wallet, the
 * first buy and the launch fee once its launchpad quoted it, on the launchpad the request names,
 * with the owner's dollar value of the first buy when the request gives one, which counts only
 * when binference has no price for the pair (decision 0478). The token is not made yet, so
 * nothing it receives is judged.
 */
export function launchSubjectOf(
  request: LaunchTokenRequest,
  fee: Amount | undefined,
  status: Pick<PolicySubject, "kind" | "isPaper" | "hasOutsideContent">,
): PolicySubject {
  const { firstBuy, firstBuyUsdMicros } = request;
  const paid = fee === undefined || fee.base === 0n ? [] : [fee];
  const bought = firstBuy === undefined ? [] : [firstBuy];
  const valued =
    firstBuy === undefined || firstBuyUsdMicros === undefined
      ? {}
      : { ownerValued: { outflow: firstBuy, usdMicros: firstBuyUsdMicros } };
  return {
    kind: status.kind,
    isPaper: status.isPaper,
    hasOutsideContent: status.hasOutsideContent,
    outflows: [...bought, ...paid],
    inflowAssets: [],
    venue: request.venue,
    ...valued,
  };
}
