import { isBridgeVenue, type Venue, type VenueContracts } from "@binference/chain";
import {
  type HostedVenue,
  launchCallsOf,
  launchReadersOf,
  roleWalletCallsOf,
} from "./hosted-venue.js";
import { isLaunchpad } from "./read-curves.js";
import type { VenueHost } from "./venue-host.js";

// The venue's contracts on a chain ask nothing of a main wallet: every call is a launch wallet's,
// and no spender is a main wallet's.
const isLaunchWalletsAlone = (declared: VenueContracts): boolean =>
  (declared.calls ?? []).every((call) => call.onlyWallet === "launch") &&
  (declared.spenders ?? []).length === 0;

const isHostedLaunchpad = (hosted: HostedVenue | undefined): boolean =>
  hosted !== undefined && isLaunchpad(hosted.venue);

// A venue with a launcher and no curve, which asks nothing of a main wallet (decision 0282).
function launchesOnlyIn(venue: Venue | undefined): boolean {
  return (
    venue?.launcher !== undefined &&
    !isLaunchpad(venue) &&
    venue.contracts.every(isLaunchWalletsAlone)
  );
}

/** What the host answers from the venues' declarations alone, with no venue code run. */
export type DeclaredAnswers = Pick<
  VenueHost,
  | "isLaunchpad"
  | "hasNoDeadline"
  | "refundsRounding"
  | "launchesOnly"
  | "bridgesOnly"
  | "hasLaunchContracts"
  | "launchCalls"
  | "roleWalletCalls"
  | "launchReaders"
>;

/** The host's answers that read the venues' declarations alone. */
export function declaredBy(venues: ReadonlyMap<string, HostedVenue>): DeclaredAnswers {
  return {
    isLaunchpad: (venue) => isHostedLaunchpad(venues.get(venue)),
    hasNoDeadline(venue, chain) {
      return venues.get(venue)?.noDeadline.has(chain) === true;
    },
    refundsRounding(venue, chain) {
      return venues.get(venue)?.refundsRounding.has(chain) === true;
    },
    launchesOnly: (venue) => launchesOnlyIn(venues.get(venue)?.venue),
    bridgesOnly: (venue) => isBridgeVenue(venues.get(venue)?.venue ?? { contracts: [] }),
    hasLaunchContracts(venue) {
      const names = [...(venues.get(venue)?.launchNames.values() ?? [])];
      return names.some((declared) => declared.size > 0);
    },
    launchCalls: (venue) => launchCallsOf(venues, venue),
    roleWalletCalls: (role, named) =>
      roleWalletCallsOf(venues, named === undefined ? { role } : { role, named }),
    launchReaders: (chain) => launchReadersOf(venues, chain),
  };
}
