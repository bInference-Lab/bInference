import type { JsonValue, LaunchOptionValue, UploadingLauncher } from "@binference/plugin-sdk";
import { describe, expect, it } from "vitest";
import { newTokenFunctionJson } from "../portal/launch-call.js";
import { lockSaltFunctionJson } from "../portal/lock-call.js";
import { newPlainTokenFunctionJson } from "../portal/plain-launch-call.js";
import { flapApiFake } from "../testing/flap-api-fake.js";
import { launcherOver } from "../testing/launch-fixtures.js";
import { scriptedPortal, venueOver } from "../testing/portal-fixtures.js";

const rows: readonly {
  readonly what: string;
  readonly options: Readonly<Record<string, LaunchOptionValue>>;
  readonly calls: readonly JsonValue[];
}[] = [
  {
    what: "a taxed token, the one call a ceiling written before plain tokens holds",
    options: { tokenKind: "taxed", saltLock: false },
    calls: [newTokenFunctionJson],
  },
  {
    what: "a plain token",
    options: { tokenKind: "plain", saltLock: false },
    calls: [newPlainTokenFunctionJson],
  },
  {
    what: "a taxed token with its salt locked",
    options: { tokenKind: "taxed", saltLock: true },
    calls: [lockSaltFunctionJson, newTokenFunctionJson],
  },
  {
    what: "a plain token with its salt locked",
    options: { tokenKind: "plain", saltLock: true },
    calls: [lockSaltFunctionJson, newPlainTokenFunctionJson],
  },
];

// Each call the venue declares for a launch wallet alone, as JSON.
function declaredLaunchCalls(): ReadonlySet<string> {
  const calls = venueOver(scriptedPortal()).contracts.flatMap((item) => item.calls ?? []);
  const launches = calls.filter((call) => call.onlyWallet === "launch");
  return new Set(launches.map((call) => JSON.stringify(call.abi)));
}

// The calls a launcher names for each row's settings, as JSON.
function namedCalls(launcher: UploadingLauncher): readonly string[] {
  const named = rows.flatMap((row) => launcher.launchCallsFor?.(row.options) ?? []);
  return named.map((abi) => JSON.stringify(abi));
}

describe("the Portal calls a Flap launch makes", () => {
  const launcher = launcherOver(flapApiFake());

  it.each(rows)("are, for $what, only its own", ({ options, calls }) => {
    expect(launcher.launchCallsFor?.(options)).toStrictEqual(calls);
  });

  it("are each a call the venue declares for a launch wallet alone", () => {
    const declared = declaredLaunchCalls();
    expect(namedCalls(launcher).filter((call) => !declared.has(call))).toStrictEqual([]);
  });
});
