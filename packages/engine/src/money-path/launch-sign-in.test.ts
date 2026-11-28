import { chainRefSchema, type Signer } from "@binference/chain";
import { signInFake } from "@binference/chain/testing";
import { err, idSchema } from "@binference/core";
import { describe, expect, it } from "vitest";
import type { IntentSnapshot } from "../intents/create-stored-intents.js";
import { launchSignInFor } from "./launch-sign-in.js";
import { testLaunchWallet, testPad, testLaunchEngine, proposeIntent } from "./test-launches.js";

const message = "Sign in to pad 648479";
const signal = { signal: new AbortController().signal };

describe("a token launch's sign-in at its upload", () => {
  it("signs in from the launch wallet before it uploads, and reaches its card", async () => {
    const { test, launcher } = await testLaunchEngine({ signsIn: { message, held: "rule" } });
    const view = await proposeIntent(test);
    expect(view).toMatchObject({ state: "awaiting_confirmation", wallet: testLaunchWallet });
    expect([launcher.signIns(), launcher.uploads().length]).toStrictEqual([
      [signInFake(message, "0x000000d9")],
      1,
    ]);
  });

  it.each([
    { held: "none", what: "no sign-in rule" },
    { held: "older", what: "an older template's rule" },
  ] as const)(
    "ends ceiling_lacks_call before any sign-in when the ceiling holds $what",
    async ({ held }) => {
      const { test, launcher } = await testLaunchEngine({ signsIn: { message, held } });
      const view = await proposeIntent(test);
      expect([view.state, view.outcome?.reason]).toStrictEqual([
        "failed_check",
        "ceiling_lacks_call",
      ]);
      expect([launcher.signIns(), launcher.uploads()]).toStrictEqual([[], []]);
    },
  );

  it("ends sign_in_unfit before its card for a message its template does not fit", async () => {
    const longer = { message: `${message}0`, held: "rule" } as const;
    const { test, launcher } = await testLaunchEngine({ signsIn: longer });
    const view = await proposeIntent(test);
    expect([view.state, view.outcome?.reason]).toStrictEqual(["failed_check", "sign_in_unfit"]);
    expect([launcher.signIns(), launcher.uploads()]).toStrictEqual([[], []]);
  });

  it("ends sign_in_refused when custody refuses the launch wallet's sign-in", async () => {
    const { test, launcher } = await testLaunchEngine({ signsIn: { message, held: "rule" } });
    test.custody.removeFrom(testLaunchWallet);
    const view = await proposeIntent(test);
    expect([view.state, view.outcome?.reason]).toStrictEqual(["failed_check", "sign_in_refused"]);
    expect(launcher.uploads()).toStrictEqual([]);
  });
});

describe("the sign-in bound to a launch", () => {
  const bound = {
    intent: idSchema("int").parse("int_0190f1c2-3b4c-7d5e-8f60-718293a4b5c6"),
    wallet: testLaunchWallet,
    launchpad: testPad,
    chain: chainRefSchema.parse("fake:1"),
  };
  const record: {
    readonly state: string;
    readonly kind: string;
    readonly isPaper: boolean;
    readonly walletId: string;
  } = { state: "checked", kind: "launchToken", isPaper: false, walletId: testLaunchWallet };

  // A sign-in over a launch the store reads with these fields, and the requests custody got,
  // which custody signs or answers as told.
  function signInOver(
    fields: Readonly<Partial<typeof record>>,
    answer: Awaited<ReturnType<Signer["signLaunchpadSignIn"]>> = { ok: true, value: "0xsigned" },
  ) {
    const asked: string[] = [];
    const signIn = launchSignInFor(
      {
        stored: {
          snapshot: async () =>
            Promise.resolve({ record: { ...record, ...fields } } as unknown as IntentSnapshot),
        },
        custody: {
          signLaunchpadSignIn: async (request) => {
            asked.push(request.message);
            return Promise.resolve(answer);
          },
        },
      },
      bound,
    );
    return { signIn, asked };
  }

  const others: readonly (readonly [string, Readonly<Partial<typeof record>>])[] = [
    ["a launch no longer uploading", { state: "quoted" }],
    ["a paper launch", { isPaper: true }],
    ["an intent of another kind", { kind: "swap" }],
    ["a launch from another wallet", { walletId: "wal_0190f1c2-3b4c-7d5e-8f60-718293a4b5c9" }],
  ];

  it.each(others)("signs nothing for %s", async (_name, fields) => {
    const { signIn, asked } = signInOver(fields);
    await expect(signIn(message, signal)).resolves.toStrictEqual(err("refused"));
    expect(asked).toStrictEqual([]);
  });

  it("asks custody for the launch's own sign-in while it uploads", async () => {
    const { signIn, asked } = signInOver({});
    await expect(signIn(message, signal)).resolves.toStrictEqual({ ok: true, value: "0xsigned" });
    expect(asked).toStrictEqual([message]);
  });

  it("answers unsupported from a custodian that signs no sign-in, and refused for any refusal", async () => {
    const unsupported = signInOver({}, err("unsupported"));
    const unknown = signInOver({}, err("unknown_wallet"));
    await expect(
      Promise.all([unsupported.signIn(message, signal), unknown.signIn(message, signal)]),
    ).resolves.toStrictEqual([err("unsupported"), err("refused")]);
  });
});
