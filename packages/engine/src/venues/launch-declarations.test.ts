import type { Launcher, VenueCall } from "@binference/chain";
import { createFakeLauncher, createFakeLaunchpad } from "@binference/chain/testing";
import type { JsonValue } from "@binference/core";
import { createManualClock } from "@binference/core/testing";
import { describe, expect, it } from "vitest";
import { testNowMs } from "../intents/test-intents.js";
import { testChains } from "../operations/test-engine.js";
import { createLaunchHost, type LaunchHost } from "./launch-host.js";
import type { LaunchSetting } from "./launch-settings.schema.js";

const pad = "fake-curve";
const taxed: JsonValue = { type: "function", name: "createTaxed", inputs: [] };
const plain: JsonValue = { type: "function", name: "createPlain", inputs: [] };
const lock: JsonValue = { type: "function", name: "lock", inputs: [] };
const declared = [taxed, plain, lock];

// The fake launchpad with three calls only a launch wallet makes, and its launcher's answer of
// the calls a launch makes when the test gives one.
function hostNaming(launchCallsFor?: Launcher["launchCallsFor"]): LaunchHost {
  const launcher = createFakeLauncher();
  const named = launchCallsFor === undefined ? launcher : { ...launcher, launchCallsFor };
  const venue = createFakeLaunchpad({ onCurve: [], launcher: named });
  const calls = declared.map((abi): VenueCall => ({
    contract: "router",
    abi,
    walletInputs: [],
    onlyWallet: "launch",
  }));
  return createLaunchHost({
    venues: [
      { ...venue, contracts: venue.contracts.map((item) => Object.assign({}, item, { calls })) },
    ],
    chains: testChains([pad]),
    clock: createManualClock(testNowMs),
    callTimeoutMs: 1_000,
    unboundFirstBuys: new Map(),
  });
}

const plainToken: readonly LaunchSetting[] = [{ name: "kind", type: "choice", value: "plain" }];

// Flap's rule in small: the create call of the token's kind, and the lock only when it is on.
const byKind = (options: Readonly<Record<string, unknown>>): readonly JsonValue[] => [
  options["kind"] === "plain" ? plain : taxed,
  ...(options["lock"] === true ? [lock] : []),
];

describe("the calls only a launch wallet makes that a launch makes", () => {
  it("are those its launchpad names for the launch's settings, as declared", () => {
    const host = hostNaming(byKind);
    const locked: readonly LaunchSetting[] = [
      ...plainToken,
      { name: "lock", type: "flag", value: true },
    ];

    expect([
      host.launchWalletCalls(pad, []),
      host.launchWalletCalls(pad, plainToken),
      host.launchWalletCalls(pad, locked),
    ]).toStrictEqual([[taxed], [plain], [plain, lock]]);
  });

  const unread: readonly {
    readonly what: string;
    readonly launchCallsFor: Launcher["launchCallsFor"];
  }[] = [
    { what: "names nothing of them", launchCallsFor: undefined },
    {
      what: "throws",
      launchCallsFor: () => {
        throw new Error("The launchpad cannot tell.");
      },
    },
    { what: "names a call it does not declare", launchCallsFor: () => [taxed, { name: "x" }] },
    {
      what: "answers no list",
      launchCallsFor: (() => "createTaxed") as unknown as Launcher["launchCallsFor"],
    },
  ];

  it.each(unread)("are every declared one when the launchpad $what", ({ launchCallsFor }) => {
    expect(hostNaming(launchCallsFor).launchWalletCalls(pad, plainToken)).toStrictEqual(declared);
  });

  it("are every declared one when the host is not given the launch's settings", () => {
    expect(hostNaming(byKind).launchWalletCalls(pad)).toStrictEqual(declared);
  });
});
