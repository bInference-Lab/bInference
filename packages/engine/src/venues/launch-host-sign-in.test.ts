import { accountRefSchema, assetRefSchema, chainRefSchema, type Launcher } from "@binference/chain";
import type { LaunchSignIn, SignInTemplate } from "@binference/chain/sign-in";
import { createFakeLauncher, createFakeLaunchpad } from "@binference/chain/testing";
import { err, ok } from "@binference/core";
import { createManualClock } from "@binference/core/testing";
import { describe, expect, it } from "vitest";
import { testNowMs } from "../intents/test-intents.js";
import { testChains } from "../operations/test-engine.js";
import type { HostedLaunch } from "./launch-calls.js";
import { createLaunchHost, type LaunchHost } from "./launch-host.js";
import type { CustodySignIn } from "./launch-sign-in-gate.js";

const pad = "fake-curve";
const chain = chainRefSchema.parse("fake:1");
const coin = assetRefSchema.parse("fake:1/slip44:1");
const live = { signal: new AbortController().signal };
const template = {
  venue: pad,
  prefix: "Sign in to pad ",
  nonceCharacters: "0123456789",
  nonceMostBytes: 6,
};
const launch: HostedLaunch = {
  venue: pad,
  wallet: accountRefSchema.parse("fake:1:0x0000000c"),
  name: "Moon Cat",
  symbol: "MCAT",
  pair: coin,
  settings: [],
};
const picture = { contentType: "image/png", bytes: new Uint8Array([137, 80]) };

function hostOf(launcher: Launcher, templates: readonly SignInTemplate[] = [template]) {
  const host: LaunchHost = createLaunchHost({
    venues: [createFakeLaunchpad({ onCurve: [], launcher })],
    chains: testChains([pad]),
    clock: createManualClock(testNowMs),
    callTimeoutMs: 1_000,
    signIns: new Map([[chain, templates]]),
  });
  return host;
}

// A launcher that keeps the sign-in it was handed and never ends its pin, whatever its signal
// says; `asked` settles once its pin was asked.
function keepingLauncher() {
  const kept: LaunchSignIn[] = [];
  let reached: (() => void) | undefined;
  const asked = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const launcher: Launcher = {
    ...createFakeLauncher(),
    pin: async (_request, options) => {
      kept.push(...(options.signIn === undefined ? [] : [options.signIn]));
      reached?.();
      return new Promise(() => {});
    },
  };
  return { launcher, kept, asked };
}

// A sign-in that records every message it is asked and answers as told, or fails with no answer.
function signInAnswering(answer: Awaited<ReturnType<CustodySignIn>> | "no_answer") {
  const asked: string[] = [];
  const signIn: CustodySignIn = async (message) => {
    asked.push(message);
    return answer === "no_answer"
      ? Promise.reject(new Error("custody is down"))
      : Promise.resolve(answer);
  };
  return { signIn, asked };
}

describe("a launch's sign-in in the launch host", () => {
  it("names the launchpad's template on its chain, and none elsewhere", () => {
    const host = hostOf(createFakeLauncher());
    expect([
      host.signInOf(pad, chain),
      host.signInOf("other", chain),
      host.signInOf(pad, chainRefSchema.parse("fake:2")),
    ]).toStrictEqual([template, undefined, undefined]);
  });

  it("hands the pin the sign-in, which the launchpad logs in with before it uploads", async () => {
    const launcher = createFakeLauncher({ signsIn: "Sign in to pad 648479" });
    const { signIn, asked } = signInAnswering(ok("0xsigned"));
    const pinned = await hostOf(launcher).pin(launch, picture, { ...live, signIn });
    expect(pinned).toMatchObject({ ok: true });
    expect([asked, launcher.signIns(), launcher.uploads().length]).toStrictEqual([
      ["Sign in to pad 648479"],
      ["0xsigned"],
      1,
    ]);
  });

  it("gives a launchpad with no template no sign-in, so its login fails", async () => {
    const launcher = createFakeLauncher({ signsIn: "Sign in to pad 648479" });
    const { signIn, asked } = signInAnswering(ok("0xsigned"));
    const pinned = await hostOf(launcher, []).pin(launch, picture, { ...live, signIn });
    expect([pinned, asked]).toStrictEqual([{ ok: false, error: "venue_down" }, []]);
  });

  it("refuses a message its template does not fit without asking, and ends the upload", async () => {
    const launcher = createFakeLauncher({ signsIn: "Sign in to pad 1234567" });
    const { signIn, asked } = signInAnswering(ok("0xsigned"));
    const pinned = await hostOf(launcher).pin(launch, picture, { ...live, signIn });
    expect([pinned, asked, launcher.uploads()]).toStrictEqual([
      { ok: false, error: "sign_in_unfit" },
      [],
      [],
    ]);
  });

  it("ends the upload with a refused sign-in, and with one that got no answer", async () => {
    const message = "Sign in to pad 648479";
    const refused = signInAnswering(err("refused"));
    const failed = signInAnswering("no_answer");
    const answers = await Promise.all([
      hostOf(createFakeLauncher({ signsIn: message })).pin(launch, picture, {
        ...live,
        signIn: refused.signIn,
      }),
      hostOf(createFakeLauncher({ signsIn: message })).pin(launch, picture, {
        ...live,
        signIn: failed.signIn,
      }),
    ]);
    expect(answers).toStrictEqual([
      { ok: false, error: "sign_in_refused" },
      { ok: false, error: "sign_in_failed" },
    ]);
  });

  it("signs nothing a launchpad asks once its pin was stopped", async () => {
    const keeping = keepingLauncher();
    const { signIn, asked } = signInAnswering(ok("0xsigned"));
    const stop = new AbortController();
    const pinned = hostOf(keeping.launcher).pin(launch, picture, { signal: stop.signal, signIn });
    await keeping.asked;
    stop.abort(new Error("engine stopping"));
    await expect(pinned).rejects.toThrow("engine stopping");
    const late = await Promise.all(
      keeping.kept.map(async (held) => held("Sign in to pad 648479", live)),
    );
    expect([late, asked]).toStrictEqual([[{ ok: false, error: "refused" }], []]);
  });
});
