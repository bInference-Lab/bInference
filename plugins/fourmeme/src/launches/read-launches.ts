import {
  type AccountRef,
  accountRefParts,
  accountRefSchema,
  bpsSchema,
  type ChainRef,
  type FoundLaunch,
  type LaunchChange,
  type LaunchesFound,
  type LaunchLogsRequest,
} from "@binference/plugin-sdk";
import { type CurveChainSetup, curveAssetOf } from "@binference/plugin-sdk/evm";
import type { Address } from "viem";
import { contractOf, helperName, managerName } from "../fourmeme-contracts.js";
import type { VenueParts } from "../venue-parts.js";
import { type CompletionTargets, launchCompletionOf } from "./launch-completion.js";
import { type ManagerEvent, managerEventOf } from "./manager-events.js";

// Every four.meme token has 18 decimals, and a curve that stopped trading sold all it offers.
const tokenDecimals = 18;
const soldOut = bpsSchema.parse(10_000);
const none: LaunchesFound = { launches: [], changes: [] };

type Created = Extract<ManagerEvent, { readonly kind: "created" }>;

const accountOn = (chain: ChainRef, address: Address): AccountRef =>
  accountRefSchema.parse(`${chain}:${address}`);

const ofToken = (events: readonly ManagerEvent[], kind: ManagerEvent["kind"], token: Address) =>
  events.filter((event) => event.kind === kind && event.token === token);

// A launch as its create event and the same transaction's buys tell it; the asset its curve
// trades against, its tax and its curve's progress come from its completion.
function launchOf(
  targets: CompletionTargets,
  events: readonly ManagerEvent[],
  created: Created,
): FoundLaunch {
  const { chain } = targets.setup;
  const { token, creator, name, symbol, index } = created;
  const buyers = new Set(
    events.flatMap((event) =>
      event.kind === "bought" && event.token === token ? event.buyer : [],
    ),
  );
  return {
    token: curveAssetOf(token, targets.setup),
    creator: accountOn(chain, creator),
    quoteAsset: targets.setup.nativeAsset,
    quoteUnread: true,
    symbol,
    name,
    decimals: tokenDecimals,
    graduated: ofToken(events, "migrated", token).length > 0,
    insiders: [...buyers].map((buyer) => accountOn(chain, buyer)),
    index,
    complete: launchCompletionOf(targets, token),
  };
}

// A curve change for each token the transaction stopped or migrated but did not create.
function changesOf(
  setup: CurveChainSetup,
  events: readonly ManagerEvent[],
  created: ReadonlySet<Address>,
): readonly LaunchChange[] {
  return events.flatMap((event): LaunchChange[] => {
    if (created.has(event.token) || (event.kind !== "stopped" && event.kind !== "migrated")) {
      return [];
    }
    const token = curveAssetOf(event.token, setup);
    return event.kind === "stopped"
      ? [{ token, curveProgressBps: soldOut, index: event.index }]
      : [{ token, graduated: true, index: event.index }];
  });
}

/**
 * The launches and curve changes one transaction's logs tell (decision 0254), from TokenManager2's
 * events alone: each `TokenCreate` the registry's TokenManager2 wrote is a launch, with the wallets
 * its same transaction's `TokenPurchase` names as insiders and its migration there. Its logs name
 * neither the asset its curve trades against nor its tax, so the launch names the coin, marks its
 * quote asset unread, and its completion reads both, with its curve's progress (decision 0476). A
 * token's `TradeStop` in a transaction that did not create it is a sold-out curve, its
 * `LiquidityAdded` a graduation. A log of any other contract, or outside its shape, is passed over;
 * a chain the venue does not trade on has none.
 */
export function readFourmemeLaunches(request: LaunchLogsRequest, parts: VenueParts): LaunchesFound {
  const setup = parts.setups.get(request.chain);
  if (setup === undefined) {
    return none;
  }
  const manager = contractOf(request.contracts, managerName);
  const own = accountRefParts(manager).address.toLowerCase();
  const events = request.logs
    .filter(({ emitter }) => accountRefParts(emitter).address.toLowerCase() === own)
    .flatMap((log) => managerEventOf(log) ?? []);
  const created = events.filter((event): event is Created => event.kind === "created");
  const targets = { setup, manager, helper: contractOf(request.contracts, helperName) };
  return {
    launches: created.map((event) => launchOf(targets, events, event)),
    changes: changesOf(setup, events, new Set(created.map(({ token }) => token))),
  };
}
