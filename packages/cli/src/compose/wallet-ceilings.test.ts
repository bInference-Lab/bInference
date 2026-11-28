import { createFakeBridgeVenue, createFakeVenue } from "@binference/chain/testing";
import { createScriptedHttp } from "@binference/core/testing";
import { describe, expect, it } from "vitest";
import { currentConfigVersion } from "../config/migrations/config-migrations.js";
import { configSchema } from "../config/schema/config.schema.js";
import { coreVenues } from "../init/ceiling-request.js";
import { selfHostedChains } from "./open-engine-parts.js";
import { ceilingChainsOf, ceilingVenuesOf } from "./wallet-ceilings.js";

const installed = [createFakeVenue(), createFakeBridgeVenue()];
const ids = (role?: "launch" | "bridge", venues: readonly string[] = ["fake-swap"]) => {
  const planned = ceilingVenuesOf(installed, { venues, role });
  return planned.ok ? planned.value.map((venue) => venue.id) : planned.error;
};

const config = configSchema.parse({
  version: currentConfigVersion,
  telegram: { botToken: { fromEnv: "TEST_BOT_TOKEN" } },
});
// The core venues, Relay among them (decision 0463).
const venues = coreVenues(createScriptedHttp([]), config.venues);
const plans = { chains: selfHostedChains(), config, venues };

// The chains of a draft the install could plan.
function draftOf(drafted: ReturnType<typeof ceilingChainsOf>) {
  if (!drafted.ok) {
    throw new Error(`Expected a draft, not ${drafted.error}.`);
  }
  return drafted.value.chains;
}

describe("the venues a wallet's ceiling is planned from", () => {
  it("gives a bridge wallet every bridge venue the install runs, whichever the agent uses", () => {
    expect(ids("bridge")).toStrictEqual(["fake-bridge"]);
    expect(ids("bridge", [])).toStrictEqual(["fake-bridge"]);
  });

  it("gives any other wallet the venues named", () => {
    expect([ids(), ids("launch")]).toStrictEqual([["fake-swap"], ["fake-swap"]]);
  });

  it("refuses a venue the install does not run, rather than leaving its rules out", () => {
    expect([
      ids(undefined, ["fake-swap", "stakehub"]),
      ids("launch", ["pancakeswap"]),
    ]).toStrictEqual(["venue_not_run", "venue_not_run"]);
  });
});

describe("a bridge wallet's ceiling as the CLI plans it", () => {
  it("holds Relay's token deposit and its depository though the agent uses only KyberSwap", () => {
    const [chain] = draftOf(ceilingChainsOf(plans, { venues: ["kyberswap"], role: "bridge" }));

    expect(chain?.calls.map((call) => [call.abi.name, call.walletInputs])).toStrictEqual([
      ["depositErc20", ["depositor"]],
    ]);
    expect(chain?.spenders).toStrictEqual(["0x4cD00E387622C35bDDB9b4c962C136462338BC31"]);
  });

  it("holds no Relay call in a main wallet's ceiling though the agent names Relay", () => {
    const [chain] = draftOf(ceilingChainsOf(plans, { venues: ["kyberswap", "relay"] }));

    expect(chain?.calls.map((call) => call.abi.name)).not.toContain("depositErc20");
    expect(chain?.spenders).not.toContain("0x4cD00E387622C35bDDB9b4c962C136462338BC31");
  });
});

describe("a launch wallet's ceiling as the CLI plans it", () => {
  it("holds the fourmeme launchpad's sign-in from the registry, which no main ceiling does", () => {
    const [launch] = draftOf(ceilingChainsOf(plans, { venues: ["kyberswap"], role: "launch" }));
    const [main] = draftOf(ceilingChainsOf(plans, { venues: ["kyberswap", "fourmeme"] }));

    expect(launch?.launch?.signIns).toStrictEqual([
      { venue: "fourmeme", prefix: "You are sign in Meme ", mostBytes: 27n },
    ]);
    expect(main?.launch).toBeUndefined();
  });
});
