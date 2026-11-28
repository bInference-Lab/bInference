import assert from "node:assert/strict";
import { idSchema } from "@binference/core";
import type { ContractCheck } from "@binference/core/testing";
import { testChain } from "../testing/custody-fixtures.js";
import { isSignedInBy, signInMessage } from "../testing/sign-in-fixtures.js";
import {
  askPrivyMessage,
  type CustodySetup,
  live,
  type PrivyCustodyHarness,
  setUp,
  setUpLaunch,
} from "./privy-custody-setup.js";

const intent = idSchema("int").parse("int_0190f1c2-3b4c-7d5e-8f60-718293a4b5c6");
const refused = { ok: false, error: "refused" };

function signInCheck(
  harness: PrivyCustodyHarness,
  name: string,
  run: (wallets: { readonly main: CustodySetup; readonly launch: CustodySetup }) => Promise<void>,
): ContractCheck {
  return {
    name,
    run: async () => {
      const subject = harness.create();
      await run({ main: await setUp(subject), launch: await setUpLaunch(subject) });
    },
  };
}

/**
 * The sign-in a launch wallet's ceiling allows (decision 0477): the adapter signs a launchpad's
 * message, and Privy itself, asked past every check of binference, refuses a message past the
 * rule's bytes or with another prefix, and any message from the main wallet, whose ceiling holds
 * no `personal_sign` rule.
 */
export function signInChecks(harness: PrivyCustodyHarness): readonly ContractCheck[] {
  return [
    signInCheck(harness, "signs a launchpad's sign-in from the launch wallet", async (w) => {
      const message = signInMessage("648479");
      const request = { wallet: w.launch.agentWallet, intent, launchpad: "fourmeme" };
      const signed = await w.launch.signer.signLaunchpadSignIn(
        { ...request, chain: testChain.ref, message },
        live(),
      );
      assert.ok(signed.ok, "The adapter refused the launch wallet's sign-in.");
      assert.ok(await isSignedInBy(signed.value, { message, address: w.launch.wallet.address }));
    }),
    signInCheck(
      harness,
      "refuses a message past the rule's bytes or of another prefix",
      async (w) => {
        const messages = [
          signInMessage("1234567"),
          "You are sign in Meme\t648479",
          "Sign in to anything 648479",
        ];
        const answers = await Promise.all(
          messages.map(async (item) => askPrivyMessage(w.launch, item)),
        );
        assert.deepEqual(
          answers,
          messages.map(() => refused),
        );
      },
    ),
    signInCheck(harness, "refuses the sign-in from the main wallet", async (w) => {
      assert.deepEqual(await askPrivyMessage(w.main, signInMessage("648479")), refused);
    }),
  ];
}
