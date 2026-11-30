import { chainRefSchema, type VenueDeclaration } from "@binference/chain";
import { bsc } from "@binference/chains";
import { createManualClock, createScriptedHttp, type ScriptedHttp } from "@binference/core/testing";
import type { VenuesConfig } from "../config/schema/chains-venues.schema.js";
import { coreVenues } from "../init/ceiling-request.js";
import { selfHostedCeilingVenues } from "./ceiling-venues.js";
import { composeChainReads } from "./chain-reads.js";
import { selfHostedChains } from "./open-engine-parts.js";
import { selfHostedBridging } from "./self-hosted-bridging.js";

/**
 * The venues a running engine plans ceilings from, over BSC reads of a node the test never asks:
 * KyberSwap and Flap stand for the venues it quotes on, as `readVenues` gives them, beside the
 * staking venues and the bridges.
 */
export function runningVenues(venues: VenuesConfig): {
  readonly venues: readonly VenueDeclaration[];
  readonly http: ScriptedHttp;
} {
  const http = createScriptedHttp([]);
  const clock = createManualClock(0);
  const bscRef = chainRefSchema.parse(bsc.id);
  const reads = composeChainReads({
    chains: selfHostedChains(),
    config: {
      enabled: [bscRef],
      rpc: { [bscRef]: { urls: ["https://node.example.org/"] } },
      relays: {},
      maxFeePerGasGwei: { [bscRef]: "1" },
    },
    http,
    clock,
  });
  const quoting = coreVenues(http, venues).filter(({ id }) => ["kyberswap", "flap"].includes(id));
  const { bridges } = selfHostedBridging({ http, clock, reads }).executor;
  return { venues: selfHostedCeilingVenues({ venues: quoting, reads, bridges }), http };
}
