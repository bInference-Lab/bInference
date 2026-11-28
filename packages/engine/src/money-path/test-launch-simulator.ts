import type { SimulatedStep, TxSimulator } from "@binference/chain";
import { createFakeFamily, type FakeLauncher } from "@binference/chain/testing";
import { testCoin } from "../intents/test-intents.js";

/**
 * What a launch's steps do on the fake chain, for a test's simulator: the create call's value
 * leaves the wallet for the launchpad, and the first buy's minimum of the token arrives.
 */
export function testLaunchSimulator(
  launcher: Pick<FakeLauncher, "decodeLaunch">,
): Pick<TxSimulator, "simulate"> {
  const family = createFakeFamily();
  const reverted: SimulatedStep = { status: "reverted", gasUsed: 0n, transfers: [], approvals: [] };
  return {
    async simulate(drafts, { signal }) {
      signal.throwIfAborted();
      return await Promise.resolve(
        drafts.map((draft): SimulatedStep => {
          const call = family.readDraft(draft);
          const launch = launcher.decodeLaunch(draft);
          if (!call.ok || !launch.ok) {
            return reverted;
          }
          const to = call.value.target;
          const paid = {
            from: draft.from,
            to,
            amount: { asset: testCoin, base: call.value.nativeValue },
          };
          const bought = launch.value.firstBuy;
          const token = launch.value.token;
          // A create call that carries no minimum gets what the fake launchpad quotes.
          const base = bought?.minOut === 0n ? bought.spend.base * 1_000n : bought?.minOut;
          const got =
            bought === undefined || base === undefined
              ? []
              : [{ from: to, to: draft.from, amount: { asset: token, base } }];
          return { status: "success", gasUsed: 21_000n, transfers: [paid, ...got], approvals: [] };
        }),
      );
    },
  };
}
