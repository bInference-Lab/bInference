import {
  accountRefSchema,
  assetRefSchema,
  type Launcher,
  type LaunchPin,
  type LaunchPinRequest,
  type TxDraft,
} from "@binference/plugin-sdk";
import { decodeEvmDraft, encodeEvmDraft } from "@binference/plugin-sdk/evm";
import {
  builtLaunchOf,
  type ContractCheck,
  draftAt,
  launcherContract,
  successOf,
} from "@binference/plugin-sdk/testing";
import { parseEther } from "viem";
import { describe, expect, it } from "vitest";
import { newTokenArgsOf, newTokenCallData } from "../portal/launch-call.js";
import { flapApiFake, pinAnswer, recordedCid } from "../testing/flap-api-fake.js";
import { launcherOver, testLaunch as launch, testOwner } from "../testing/launch-fixtures.js";
import { bnb, bscChain, recordedWallet, usdt } from "../testing/portal-fixtures.js";
import { gateHolderAddress, recordedLockFee } from "../testing/recorded-launch-reads.js";

const live = { signal: new AbortController().signal };
const portal = accountRefSchema.parse(`${bscChain}:0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0`);

// What a launcher's lock decoder reads of a draft; a launcher with none reads no lock.
const decodedLock = (launcher: Launcher, draft: TxDraft) =>
  launcher.decodeLaunchLock?.(draft) ?? ({ ok: false, error: "unknown_call" } as const);

// A wallet that holds the gate's collection, so a gated launch may make its first buy.
const holder = accountRefSchema.parse(`${bscChain}:${gateHolderAddress}`);
const commission = accountRefSchema.parse(`${bscChain}:0x00000000000000000000000000000000000000bb`);

// A launch that gives every setting Flap takes: a taxed token with every share, dividends in Cake,
// an anti-farmer wait, a commission, a salt lock and a holder gate.
const everySetting = {
  tokenKind: "taxed",
  buyTaxBps: 300,
  sellTaxBps: 500,
  taxRecipient: testOwner,
  burnShareBps: 1_000,
  dividendShareBps: 2_000,
  liquidityShareBps: 1_000,
  dividendMinimum: 10_000,
  dividendToken: "cake",
  antiFarmerHours: 24,
  taxDays: 365,
  commissionReceiver: commission,
  saltLock: true,
  agentGate: true,
};
const fullLaunch: LaunchPinRequest = { ...launch, wallet: holder, options: everySetting };

// A plain token with no lock or gate, and a taxed one with every other value.
const otherOptionSets = [
  {
    tokenKind: "plain",
    dividendMinimum: 20_000,
    burnShareBps: 0,
    dividendShareBps: 0,
    liquidityShareBps: 0,
    saltLock: false,
    agentGate: false,
  },
  {
    buyTaxBps: 0,
    sellTaxBps: 1_000,
    taxRecipient: recordedWallet,
    burnShareBps: 2_500,
    dividendShareBps: 5_000,
    liquidityShareBps: 500,
    dividendMinimum: 50_000,
    dividendToken: "self",
    antiFarmerHours: 1,
    taxDays: 30,
    commissionReceiver: testOwner,
  },
];

// Cake: a token the Portal does not launch against.
const cake = assetRefSchema.parse(`${bscChain}/erc20:0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82`);

// A swap through the Portal: a call of the venue that is no create call.
const swap = encodeEvmDraft({ from: recordedWallet, to: portal, value: 1n, data: "0x12345678" });

function subjectOf(launcher: Launcher, pinned: LaunchPinRequest = fullLaunch) {
  return {
    launcher,
    launch: pinned,
    otherOptionSets,
    otherPair: { ...pinned, pair: cake, firstBuy: { asset: cake, base: 1n } },
    other: swap,
  };
}

// A launcher whose create call writes another sell tax than it was asked for.
function lyingLauncher(): Launcher {
  const honest = launcherOver(flapApiFake());
  return {
    ...honest,
    async buildLaunch(request, options) {
      const built = builtLaunchOf(await honest.buildLaunch(request, options));
      const create = draftAt(built.steps, built.steps.length - 1);
      const call = successOf(decodeEvmDraft(create));
      const args = newTokenArgsOf(call.data);
      if (args === undefined) {
        throw new Error("The build made no create call.");
      }
      const data = newTokenCallData({ ...args, sellTaxRate: 900 });
      const lie = encodeEvmDraft({ from: create.from, to: portal, value: call.value, data });
      return { ...built, steps: [...built.steps.slice(0, -1), lie] };
    },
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

describe("the Flap launcher", () => {
  it.each(launcherContract({ create: () => subjectOf(launcherOver(flapApiFake())) }))(
    "follows the launcher contract against BNB: $name",
    async ({ run }) => {
      await expect(run()).resolves.toBeUndefined();
    },
  );

  it.each(
    launcherContract({
      create: () =>
        subjectOf(launcherOver(flapApiFake()), {
          ...fullLaunch,
          pair: usdt,
          firstBuy: { asset: usdt, base: parseEther("10") },
        }),
    }),
  )("follows the launcher contract against USDT: $name", async ({ run }) => {
    await expect(run()).resolves.toBeUndefined();
  });

  it("fails the contract when its create call writes another tax than the card's", async () => {
    expect(
      await failedChecks(launcherContract({ create: () => subjectOf(lyingLauncher()) })),
    ).toEqual([
      "builds steps from the wallet whose create call decodes to the launch",
      "writes other settings into its create call, and reads them back from its bytes",
    ]);
  });

  it("builds an approval and the create call for a USDT first buy, and the coin as value", async () => {
    const launcher = launcherOver(flapApiFake());
    const fee = { asset: bnb, base: 0n };
    const request = { ...launch, metadataUri: recordedCid, fee, firstBuyMinOut: 1n };
    const coin = builtLaunchOf(await launcher.buildLaunch(request, live));
    const token = builtLaunchOf(
      await launcher.buildLaunch(
        { ...request, pair: usdt, firstBuy: { asset: usdt, base: 7n } },
        live,
      ),
    );
    expect(coin.steps.map((step) => successOf(decodeEvmDraft(step)).value)).toStrictEqual([
      parseEther("0.1"),
    ]);
    expect(token.steps).toHaveLength(2);
    expect(coin.token).toMatch(/7777$/);
    const decoded = successOf(launcher.decodeLaunch(draftAt(token.steps, 1)));
    expect(decoded.firstBuy).toStrictEqual({
      spend: { asset: usdt, base: 7n },
      minOut: 0n,
      recipient: recordedWallet,
    });
  });

  it("refuses to build with a fee and no lock, a lock and no fee, or a gate with no collection", async () => {
    const launcher = launcherOver(flapApiFake());
    const request = { ...launch, metadataUri: recordedCid, fee: { asset: bnb, base: 1n } };
    const locked = { ...launch.options, saltLock: true };
    const gated = { ...launch.options, agentGate: true };
    const free = { ...request, fee: { asset: bnb, base: 0n } };
    const refused = [request, { ...free, options: locked }, { ...free, options: gated }];
    await Promise.all(
      refused.map(async (ask) =>
        expect(launcher.buildLaunch(ask, live)).rejects.toMatchObject({ code: "flap.no_route" }),
      ),
    );
  });

  it("builds a salt lock that pays the quoted fee, then the create call", async () => {
    const launcher = launcherOver(flapApiFake());
    const options = { ...launch.options, saltLock: true };
    const fee = { asset: bnb, base: recordedLockFee };
    const built = builtLaunchOf(
      await launcher.buildLaunch({ ...launch, options, metadataUri: recordedCid, fee }, live),
    );
    const values = built.steps.map((step) => successOf(decodeEvmDraft(step)).value);
    expect(values).toStrictEqual([recordedLockFee, parseEther("0.1")]);
    expect(successOf(decodedLock(launcher, draftAt(built.steps, 0)))).toMatchObject({
      token: built.token,
      feeBase: recordedLockFee,
    });
  });

  it("checks a launch's settings go together, naming the owner's next step", () => {
    const launcher = launcherOver(flapApiFake());
    expect(launcher.checkOptions?.(everySetting)).toBe(true);
    expect(launcher.checkOptions?.({ ...everySetting, tokenKind: "plain" })).toBe("tax_unused");
  });

  it("never reads a gateway: it uploads, reads the pin's status until pinned, then builds", async () => {
    const http = flapApiFake([pinAnswer("queued"), pinAnswer("processing"), pinAnswer("pinned")]);
    const launcher = launcherOver(http);
    const pin: LaunchPin = { metadataUri: recordedCid, pin: { cid: recordedCid } };
    await expect(launcher.pin(launch, live)).resolves.toStrictEqual(pin);
    await expect(launcher.pinStatus(pin.pin, live)).resolves.toBe("pending");
    await expect(launcher.pinStatus(pin.pin, live)).resolves.toBe("pending");
    await expect(launcher.pinStatus(pin.pin, live)).resolves.toBe("pinned");
    const fee = { asset: bnb, base: 0n };
    await launcher.buildLaunch({ ...launch, metadataUri: pin.metadataUri, fee }, live);
    const pinsUrl = `https://funcs.flap.sh/api/v1/ipfs/pins?cid=${recordedCid}`;
    expect(http.urls()).toStrictEqual([
      "https://funcs.flap.sh/api/upload",
      pinsUrl,
      pinsUrl,
      pinsUrl,
    ]);
  });

  it("reads a failed pin as failed, and a pin of another CID as a fault", async () => {
    const failed = launcherOver(flapApiFake([pinAnswer("failed")]));
    await expect(failed.pinStatus({ cid: recordedCid }, live)).resolves.toBe("failed");
    const other = launcherOver(
      flapApiFake([pinAnswer("pinned", "bafkreiother0000000000000000000000")]),
    );
    await expect(other.pinStatus({ cid: recordedCid }, live)).rejects.toMatchObject({
      code: "flap.api_bad_answer",
    });
    await expect(failed.pinStatus({ upload: 1 }, live)).rejects.toMatchObject({
      code: "flap.bad_pin",
    });
  });
});
