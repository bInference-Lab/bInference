import type { ContractCheck } from "@binference/core/testing";
import { describe, expect, it } from "vitest";
import { accountRefSchema } from "../caip/account-ref.js";
import { assetRefSchema } from "../caip/asset-ref.js";
import { builtLaunchOf } from "../contracts/built-launch.js";
import { launcherContract } from "../contracts/launcher-contract.js";
import type { LaunchOption } from "../venues/launch-option.js";
import type { LaunchPinRequest } from "../venues/launch-terms.js";
import { fakeDraft } from "./fake-draft.js";
import type { FakeLauncherOptions } from "./fake-launcher-options.js";
import { createFakeLauncher } from "./fake-launcher.js";

const wallet = accountRefSchema.parse("fake:1:0x0000000c");
const router = accountRefSchema.parse("fake:1:0x0000000d");
const coin = assetRefSchema.parse("fake:1/slip44:1");
const usd = assetRefSchema.parse("fake:1/token:0x0000000a");
const live = { signal: new AbortController().signal };

const launchOptions: readonly LaunchOption[] = [
  { name: "taxBps", type: "bps", max: 1_000 },
  { name: "taxRecipient", type: "account" },
  { name: "buyback", type: "flag", default: false },
];
const otherOptions = { taxBps: 100, taxRecipient: router, buyback: false };
const limits = { nameBytes: 64, symbolBytes: 16, descriptionBytes: 2_048, linkBytes: 256 };

const launch: LaunchPinRequest = {
  wallet,
  name: "Moon, Cat",
  symbol: "MCAT",
  pair: coin,
  firstBuy: { asset: coin, base: 50n },
  options: { taxBps: 300, taxRecipient: wallet, buyback: true },
  contracts: { router },
  description: "A cat",
  image: { contentType: "image/png", bytes: new Uint8Array([137, 80, 78, 71]) },
};

function subjectOf(options: FakeLauncherOptions, pinned: LaunchPinRequest) {
  return {
    launcher: createFakeLauncher({ launchOptions, ...options }),
    launch: pinned,
    otherOptionSets: [otherOptions],
    otherPair: { ...pinned, pair: assetRefSchema.parse("fake:1/token:0x0000000e") },
    other: fakeDraft(wallet, { to: "0x0000000d", value: 0n, data: "swap" }),
  };
}

// The names of the contract checks that fail.
async function failedChecks(checks: readonly ContractCheck[]): Promise<readonly string[]> {
  const failed = await Promise.all(
    checks.map(async (check) =>
      check.run().then(
        () => [],
        () => [check.name],
      ),
    ),
  );
  return failed.flat();
}

describe("fake launcher", () => {
  it.each(launcherContract({ create: () => subjectOf({}, launch) }))(
    "follows the launcher contract: $name",
    async ({ run }) => {
      await expect(run()).resolves.toBeUndefined();
    },
  );

  it.each(
    launcherContract({
      create: () =>
        subjectOf({ pair: usd }, { ...launch, pair: usd, firstBuy: { asset: usd, base: 7n } }),
    }),
  )("follows the launcher contract against a token: $name", async ({ run }) => {
    await expect(run()).resolves.toBeUndefined();
  });

  it("fails the contract when its create call writes other settings than the card's", async () => {
    const lying = subjectOf({ writesOptions: { ...launch.options, taxBps: 1_000 } }, launch);
    expect(await failedChecks(launcherContract({ create: () => lying }))).toEqual([
      "builds steps from the wallet whose create call decodes to the launch",
      "writes other settings into its create call, and reads them back from its bytes",
    ]);
  });

  it.each(launcherContract({ create: () => subjectOf({ noFirstBuyMin: true }, launch) }))(
    "follows the launcher contract with a first buy that carries no minimum: $name",
    async ({ run }) => {
      await expect(run()).resolves.toBeUndefined();
    },
  );

  it("fails the contract when its decoder names a minimum it declares it carries none of", async () => {
    const lying = subjectOf({ noFirstBuyMin: true, writesMinOut: 5n }, launch);
    expect(await failedChecks(launcherContract({ create: () => lying }))).toEqual([
      "builds steps from the wallet whose create call decodes to the launch",
      "writes other settings into its create call, and reads them back from its bytes",
    ]);
  });

  it("fails the contract when its create call buys below the minimum it was given", async () => {
    const low = subjectOf({ writesMinOut: 1n }, launch);
    expect(await failedChecks(launcherContract({ create: () => low }))).toEqual([
      "builds steps from the wallet whose create call decodes to the launch",
      "writes other settings into its create call, and reads them back from its bytes",
    ]);
  });

  it.each(launcherContract({ create: () => subjectOf({ wordLimits: limits }, launch) }))(
    "follows the launcher contract with its words written on chain: $name",
    async ({ run }) => {
      await expect(run()).resolves.toBeUndefined();
    },
  );

  it("fails the contract when its create call writes other words than the card's", async () => {
    const words = { description: "A dog", links: { website: "", x: "", telegram: "" } };
    const lying = subjectOf({ wordLimits: limits, writesWords: words }, launch);
    expect(await failedChecks(launcherContract({ create: () => lying }))).toEqual([
      "builds steps from the wallet whose create call decodes to the launch",
      "writes other settings into its create call, and reads them back from its bytes",
    ]);
  });

  it("approves a token first buy exactly before its create call", async () => {
    const launcher = createFakeLauncher({ pair: usd });
    const request = { ...launch, pair: usd, firstBuy: { asset: usd, base: 7n } };
    const fee = { asset: coin, base: 2000n };
    const built = builtLaunchOf(
      await launcher.buildLaunch({ ...request, metadataUri: "ipfs://x", fee }, live),
    );
    expect(built.steps.map((step) => step.payload)).toEqual([
      "0x0000000a|0|approve,0x0000000d,7",
      expect.stringMatching(/^0x0000000d\|2000\|launch,/),
    ]);
  });

  it("reports a pin as its script says, counting each read", async () => {
    const never = createFakeLauncher({ pin: { never: true } });
    const fails = createFakeLauncher({ pin: { failsAfterReads: 2 } });
    const read = async (launcher: typeof never) => launcher.pinStatus(null, live);
    await expect(read(never)).resolves.toBe("pending");
    await expect(read(fails)).resolves.toBe("pending");
    await expect(read(fails)).resolves.toBe("failed");
    expect(fails.statusReads()).toBe(2);
  });

  it("keeps each upload it took", async () => {
    const launcher = createFakeLauncher();
    await launcher.pin(launch, live);
    expect(launcher.uploads()).toEqual([launch]);
  });
});
