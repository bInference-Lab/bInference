import {
  type ChainRef,
  defineLaunchpad,
  type LaunchpadVenue,
  type VenueCall,
  type VenueDeclaration,
} from "@binference/plugin-sdk";
import { curveChainSetupsOf } from "@binference/plugin-sdk/evm";
import { readCurvePrice } from "./curve/read-curve-price.js";
import { readCurve } from "./curve/read-curve.js";
import { portalName } from "./flap-assets.js";
import type { FlapOptions } from "./flap-options.js";
import { createFlapLauncher } from "./launch/flap-launcher.js";
import { launchPartsOf } from "./launch/launch-parts.js";
import { readFlapLaunches } from "./launches/read-launches.js";
import { newTokenFunctionJson } from "./portal/launch-call.js";
import { lockSaltFunctionJson } from "./portal/lock-call.js";
import { newPlainTokenFunctionJson } from "./portal/plain-launch-call.js";
import { swapFunctionJson } from "./portal/portal-calls.js";
import { portalEventIds } from "./portal/portal-events.js";
import { quoteTrade } from "./quote/quote-trade.js";
import { buildSwap } from "./router/build-swap.js";
import { decodeSwap } from "./router/decode-swap.js";

// The launch calls, a launch wallet's alone: the salt lock and the two create calls.
const launchCalls: readonly VenueCall[] = [
  lockSaltFunctionJson,
  newTokenFunctionJson,
  newPlainTokenFunctionJson,
].map((abi) => ({ contract: portalName, abi, walletInputs: [], onlyWallet: "launch" }));

/**
 * What the `flap` launchpad declares on each chain it trades on: the registry's Portal, its trade
 * call `swapExactInput`, its create calls `newTokenV6` and `newTokenV7` and its salt lock
 * `lockSalt`, which all pay the calling wallet or none and so pin no input, the launch calls a
 * launch wallet's alone (decisions 0271 and 0480), the Portal as the one spender, and no deadline.
 * It reads no chain, so the composition root can list the venue's contracts, such as for a
 * wallet's ceiling, before it opens any RPC.
 */
export function flapDeclaration(chains: readonly ChainRef[]): VenueDeclaration {
  return {
    id: "flap",
    contracts: chains.map((chain) => ({
      chain,
      names: [portalName],
      calls: [{ contract: portalName, abi: swapFunctionJson, walletInputs: [] }, ...launchCalls],
      spenders: [portalName],
      noDeadline: true,
    })),
  };
}

/**
 * Creates the `flap` launchpad: buys and sells of the tokens on Flap's bonding curves, quoted and
 * read through Flap's Portal by `eth_call` on each chain's RPC failover. On each chain it declares
 * the registry's Portal: its trades call the Portal's `swapExactInput` alone, which pays the
 * calling wallet and takes no deadline, so the chain declares `noDeadline`, and an approval names
 * only the Portal. Its curve read says which tokens Flap holds, and its quotes name the tax the
 * Portal takes on the curve. Its price read gives the price watcher the Portal's own curve price
 * of a token each block. Its launch reading gives the launch feed each token the Portal creates,
 * from the Portal's own events (decision 0254). Given its launch options, it launches taxed and
 * plain tokens with their first buy (decisions 0271 and 0480). Bad options are a fault
 * (`flap.bad_options`).
 */
export function createFlapVenue(options: FlapOptions): LaunchpadVenue {
  const parts = { setups: curveChainSetupsOf(options.chains, { id: "flap", name: "Flap" }) };
  const { launches } = options;
  return defineLaunchpad({
    ...flapDeclaration([...parts.setups.keys()]),
    quote: async (request, { signal }) => quoteTrade(request, parts, signal),
    build: async (request, { signal }) => buildSwap(request, parts, signal),
    decode: (draft) => decodeSwap(draft, parts),
    curve: async (request, { signal }) => readCurve(request, parts, signal),
    priceRead: async (request, { signal }) => readCurvePrice(request, parts, signal),
    launchEvents: portalEventIds,
    readLaunches: (request) => readFlapLaunches(request, parts),
    ...(launches === undefined
      ? {}
      : { launcher: createFlapLauncher(launchPartsOf(launches, parts.setups)) }),
  });
}
