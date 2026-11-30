import {
  type AccountRef,
  accountRefSchema,
  type AssetRef,
  assetRefSchema,
  type UploadingLauncher,
  type LaunchPinRequest,
  type SimulatedStep,
  type TxSimulator,
} from "@binference/plugin-sdk";
import { curveChainSetupsOf, decodeEvmDraft, type RpcFailover } from "@binference/plugin-sdk/evm";
import { createSeededRandom } from "@binference/plugin-sdk/testing";
import { type Address, getAddress, type Hex, parseEther, zeroAddress } from "viem";
import { createFlapVenue } from "../flap-venue.js";
import { type LaunchParts, launchPartsOf } from "../launch/launch-parts.js";
import { tokenAddressOf } from "../launch/vanity-salt.js";
import { newTokenArgsOf } from "../portal/launch-call.js";
import { newPlainTokenArgsOf } from "../portal/plain-launch-call.js";
import { type FlapApiFake, flapApiFake } from "./flap-api-fake.js";
import {
  bnb,
  bscChain,
  portalContracts,
  recordedWallet,
  scriptedPortal,
  usd1,
  usdt,
} from "./portal-fixtures.js";
import {
  cakeAddress,
  gateCollectionAddress,
  recordedLaunchAnswers,
  swapRegistryAddress,
  usdcAddress,
} from "./recorded-launch-reads.js";

const implementation = getAddress("0x024f18294970B5c76c0691b87f138A0317156422");
const plainImplementation = getAddress("0x88881b6f03090462a969eC7f48385744Eeb63333");

const account = (address: string): AccountRef => accountRefSchema.parse(`${bscChain}:${address}`);
const erc20 = (address: string): AssetRef => assetRefSchema.parse(`${bscChain}/erc20:${address}`);

/** Cake on BSC, a registry token a tax token may pay dividends in. */
export const cake: AssetRef = erc20(cakeAddress);

/** USDC on BSC, a quote token the Portal takes that the venue's curves are not given. */
export const usdc: AssetRef = erc20(usdcAddress);

/**
 * What a 0.1 BNB first buy of a token with a 3% buy tax got in a dry run of `newTokenV6` on BSC
 * on 2026-10-20: about 17.04 million tokens, after the 1% curve fee and the tax.
 */
export const recordedFirstBuyOut = 17_042_259_171_263_630_532_392_559n;

// The token a create call of either kind makes, by the kind's implementation, and its first buy.
function createdOf(data: Hex, portal: Address) {
  const taxed = newTokenArgsOf(data);
  const args = taxed ?? newPlainTokenArgsOf(data);
  const maker = {
    portal,
    implementation: taxed === undefined ? plainImplementation : implementation,
  };
  return args === undefined
    ? undefined
    : {
        token: tokenAddressOf(maker, args.salt),
        quoteToken: args.quoteToken,
        quoteAmt: args.quoteAmt,
      };
}

// The pair asset a create call's first buy spends: the chain's coin for the zero address.
const pairAssetOf = (quoteToken: Address): AssetRef =>
  quoteToken === zeroAddress ? bnb : erc20(quoteToken);

// The create call's first buy as the Portal moves it: the spend in, the token and any refund out.
function spendTransfers(
  made: NonNullable<ReturnType<typeof createdOf>> & {
    readonly portal: AccountRef;
    readonly wallet: AccountRef;
  },
  paid: { readonly out: bigint; readonly refund: bigint },
): SimulatedStep["transfers"] {
  const pair = pairAssetOf(made.quoteToken);
  const back = { from: made.portal, to: made.wallet, amount: { asset: pair, base: paid.refund } };
  return [
    { from: made.wallet, to: made.portal, amount: { asset: pair, base: made.quoteAmt } },
    { from: made.portal, to: made.wallet, amount: { asset: erc20(made.token), base: paid.out } },
    ...(paid.refund > 0n ? [back] : []),
  ];
}

/**
 * A simulator that runs a Flap launch's steps as the Portal does in the recorded dry run: every
 * step succeeds, and a create call of either kind with a first buy takes its spend from its caller
 * and pays it `out` of the token its salt makes, and `refund` of the spend back, as a holder gate's
 * cap does.
 */
export function dryRunSimulator(
  out: bigint = recordedFirstBuyOut,
  refund = 0n,
): Pick<TxSimulator, "simulate"> & { readonly runs: () => number } {
  const counted = { runs: 0 };
  return {
    async simulate(drafts, { signal }) {
      signal.throwIfAborted();
      counted.runs += 1;
      return await Promise.resolve(
        drafts.map((draft): SimulatedStep => {
          const call = decodeEvmDraft(draft);
          const created = call.ok ? createdOf(call.value.data, call.value.to) : undefined;
          const transfers =
            created === undefined || created.quoteAmt === 0n || !call.ok
              ? []
              : spendTransfers(
                  { ...created, portal: account(call.value.to), wallet: draft.from },
                  {
                    out,
                    refund,
                  },
                );
          return { status: "success", gasUsed: 46_000n, transfers, approvals: [] };
        }),
      );
    },
    runs: () => counted.runs,
  };
}

/** Flap's launch chain on BSC, with the registry's parts its launches read. */
function launchChainOver(simulator: Pick<TxSimulator, "simulate">) {
  return {
    chain: bscChain,
    simulator,
    taxTokenImplementation: account(implementation),
    plainTokenImplementation: account(plainImplementation),
    swapRegistry: account(swapRegistryAddress),
    gateCollection: account(gateCollectionAddress),
    dividendTokens: [
      { symbol: "Cake", token: cake },
      { symbol: "USD1", token: usd1 },
    ],
  };
}

const curveChain = (rpc: RpcFailover) => ({
  chain: bscChain,
  nativeAsset: bnb,
  quoteTokens: [usdt, usd1, usdc],
  rpc,
});

/** The launcher's parts on BSC over a fake of Flap's API, a dry-run simulator and recorded reads. */
export function launchPartsOver(
  http: FlapApiFake = flapApiFake(),
  simulator: Pick<TxSimulator, "simulate"> = dryRunSimulator(),
  rpc: RpcFailover = scriptedPortal(recordedLaunchAnswers),
): LaunchParts {
  const setups = curveChainSetupsOf([curveChain(rpc)], { id: "flap", name: "Flap" });
  const random = createSeededRandom(271);
  return launchPartsOf({ http, random, chains: [launchChainOver(simulator)] }, setups);
}

/** Flap's launcher on BSC over a fake of its API, a dry-run simulator and recorded reads. */
export function launcherOver(
  http: FlapApiFake,
  simulator: Pick<TxSimulator, "simulate"> = dryRunSimulator(),
): UploadingLauncher {
  const venue = createFlapVenue({
    chains: [curveChain(scriptedPortal(recordedLaunchAnswers))],
    launches: { http, random: createSeededRandom(271), chains: [launchChainOver(simulator)] },
  });
  const { launcher } = venue;
  if (launcher?.pin === undefined || launcher.pinStatus === undefined) {
    throw new Error("The venue launches no token, or uploads nothing.");
  }
  return { ...launcher, pin: launcher.pin, pinStatus: launcher.pinStatus };
}

/** The tax recipient of {@link testLaunch}. */
export const testOwner: AccountRef = accountRefSchema.parse(
  `${bscChain}:0x00000000000000000000000000000000000000AA`,
);

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** A launch of a tax token against BNB with a 0.1 BNB first buy, for the recorded wallet. */
export const testLaunch: LaunchPinRequest = {
  wallet: recordedWallet,
  name: "Moon Cat",
  symbol: "MCAT",
  pair: bnb,
  firstBuy: { asset: bnb, base: parseEther("0.1") },
  options: {
    tokenKind: "taxed",
    buyTaxBps: 300,
    sellTaxBps: 500,
    taxRecipient: testOwner,
    burnShareBps: 0,
    dividendShareBps: 0,
    liquidityShareBps: 0,
    taxDays: 365,
    saltLock: false,
    agentGate: false,
  },
  contracts: portalContracts,
  description: "A cat on the moon",
  links: { website: "https://moon.example", x: "https://x.com/mooncat" },
  image: { contentType: "image/png", bytes: png },
};
