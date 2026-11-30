import type { AssetTransfer, SimulatedStep, TxSimulator } from "@binference/chain";
import { describe, expect, it } from "vitest";
import { testCoin } from "../intents/test-intents.js";
import { proposeIntent, testLaunchEngine } from "./test-launches.js";

// What the create call pays the launchpad in the coin, paid back less 4 base units, as four.meme's
// first buy pays back what its curve rounds off (decision 0476).
function refundOf(step: SimulatedStep): readonly AssetTransfer[] {
  return step.transfers
    .filter((transfer) => transfer.amount.asset === testCoin)
    .map((paid) => ({ from: paid.to, to: paid.from, amount: { asset: testCoin, base: 4n } }));
}

function refunding(real: Pick<TxSimulator, "simulate">): Pick<TxSimulator, "simulate"> {
  return {
    async simulate(drafts, options) {
      const steps = await real.simulate(drafts, options);
      return steps.map((step) =>
        Object.assign({}, step, { transfers: [...step.transfers, ...refundOf(step)] }),
      );
    },
  };
}

describe("a launch whose first buy pays back what it rounds off", () => {
  it("opens its card when the launchpad declares it, with what the wallet spent", async () => {
    const { test } = await testLaunchEngine({ refundsRounding: true, simulator: refunding });
    const view = await proposeIntent(test);
    expect(view.state).toBe("awaiting_confirmation");
    expect(view.simulation?.spent).toStrictEqual([{ asset: testCoin, base: 1_001_996n }]);
  });

  it("ends effects_differ when the launchpad never declared it", async () => {
    const { test } = await testLaunchEngine({ simulator: refunding });
    const view = await proposeIntent(test);
    expect([view.state, view.outcome?.reason]).toStrictEqual(["failed_check", "effects_differ"]);
  });
});
