// What Flap's launch fork tests share: Flap's launcher on the fork, a launch quoted, built and
// landed from its quote, and reads of what it made. Each test file pins the fork again, and the
// public node keeps a block's state about a minute, so the launches are split over files that
// each stay within it.
import { bscContract, bscToken, type Fork } from "@binference/chain-evm/fork";
import {
  type AccountRef,
  accountRefSchema,
  type AssetRef,
  assetRefSchema,
  type LaunchTerms,
  type SimulatedStep,
  type TxDraft,
  type UploadingLauncher,
} from "@binference/plugin-sdk";
import { decodeEvmDraft } from "@binference/plugin-sdk/evm";
import { builtLaunchOf, createSeededRandom } from "@binference/plugin-sdk/testing";
import {
  type Abi,
  type Address,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  type Hex,
  parseAbi,
  parseEther,
  type TransactionReceipt,
} from "viem";
import { z } from "zod";
import { createFlapVenue } from "../flap-venue.js";
import { flapApiFake } from "../testing/flap-api-fake.js";

/** Flap's Portal on BSC, from the registry. */
export const portal: Address = bscContract("flap", "portal");
/** The registry's gate collection, Agent or Real Person, which a gated launch names. */
export const aorp: Address = bscContract("flap", "gate-collection");
const transfer = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
// What the test reads back of a launched token, its Portal and its tax processor and dividends.
const readAbi: Abi = parseAbi([
  "struct TokenStateV8Safe { uint8 status; uint256 reserve; uint256 circulatingSupply; uint256 price; uint8 tokenVersion; uint256 r; uint256 h; uint256 k; uint256 dexSupplyThresh; address quoteTokenAddress; bool nativeToQuoteSwapEnabled; bytes32 extensionID; uint256 buyTaxRate; uint256 sellTaxRate; address pool; uint256 progress; uint8 lpFeeProfile; uint8 dexId; }",
  "function getTokenV8Safe(address token) view returns (TokenStateV8Safe state)",
  "function nftGate(address token) view returns (address nft)",
  "function getSaltLock(bytes32 salt) view returns ((address locker, uint8 tokenVersion, bool isUsed) entry)",
  "function buyTaxRate() view returns (uint16)",
  "function sellTaxRate() view returns (uint16)",
  "function antiFarmerDuration() view returns (uint256)",
  "function taxProcessor() view returns (address)",
  "function dividendContract() view returns (address)",
  "function minimumShareBalance() view returns (uint256)",
  "function dividendToken() view returns (address)",
  "function marketAddress() view returns (address)",
  "function commissionReceiver() view returns (address)",
  "function feeConfig() view returns (uint256, uint256, uint256, uint256, uint256, uint256)",
  "function balanceOf(address owner) view returns (uint256)",
]);

const pancakeAbi = parseAbi([
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
]);

/** An ERC-20 of the fork's chain as its asset id. */
export const erc20Of = (fork: Fork, address: Address): AssetRef =>
  assetRefSchema.parse(`${fork.chain.ref}/erc20:${getAddress(address)}`);
/** An account of the fork's chain as its account id. */
export const accountOf = (fork: Fork, address: Address): AccountRef =>
  accountRefSchema.parse(`${fork.chain.ref}:${getAddress(address)}`);

async function land(fork: Fork, draft: TxDraft): Promise<TransactionReceipt> {
  const call = decodeEvmDraft(draft);
  if (!call.ok) {
    throw new Error("The draft is no EVM call.");
  }
  const { from, to, value, data } = call.value;
  return fork.send({ from, to, value, data, gas: 12_000_000n });
}

// Each step's ERC-20 transfers, as a simulator reports them.
function transfersOf(fork: Fork, receipt: TransactionReceipt): SimulatedStep["transfers"] {
  return receipt.logs.flatMap((log) => {
    try {
      const event = decodeEventLog({ abi: transfer, data: log.data, topics: log.topics });
      const { from, to, value } = event.args;
      return [
        {
          from: accountOf(fork, from),
          to: accountOf(fork, to),
          amount: { asset: erc20Of(fork, log.address), base: value },
        },
      ];
    } catch {
      return [];
    }
  });
}

// One draft after another: a lock lands before an approval, and both before the create call.
async function landAll(
  fork: Fork,
  drafts: readonly TxDraft[],
): Promise<readonly TransactionReceipt[]> {
  return drafts.reduce<Promise<readonly TransactionReceipt[]>>(
    async (landing, draft) => [...(await landing), await land(fork, draft)],
    Promise.resolve([]),
  );
}

// Runs the steps on the fork one after another and undoes them, as the chain's simulator would.
async function simulate(fork: Fork, drafts: readonly TxDraft[]): Promise<readonly SimulatedStep[]> {
  const snapshot = await fork.call("evm_snapshot", []);
  try {
    const receipts = await landAll(fork, drafts);
    return receipts.map((receipt) => ({
      status: receipt.status,
      gasUsed: receipt.gasUsed,
      transfers: transfersOf(fork, receipt),
      approvals: [],
    }));
  } finally {
    await fork.call("evm_revert", [snapshot]);
  }
}

/** The quote tokens the composition root gives Flap's curves, which a launch may pair with. */
export const quoteTokensOf = (fork: Fork): readonly AssetRef[] =>
  ["USDT", "USD1", "USDC"].map((symbol) => erc20Of(fork, bscToken(symbol)));

// Flap's launcher on the fork, with the registry's parts its launches read, and Cake as a dividend
// token; its API is a fake, which the test never asks, since it names each launch's metadata.
function launcherOn(fork: Fork): UploadingLauncher {
  const { ref: chain, nativeAsset } = fork.chain;
  const flap = (name: string) => accountOf(fork, bscContract("flap", name));
  const venue = createFlapVenue({
    chains: [{ chain, nativeAsset, quoteTokens: quoteTokensOf(fork), rpc: fork.rpc }],
    launches: {
      http: flapApiFake(),
      random: createSeededRandom(476),
      chains: [
        {
          chain,
          simulator: { simulate: async (drafts) => simulate(fork, drafts) },
          taxTokenImplementation: flap("tax-token-v3-implementation"),
          plainTokenImplementation: flap("standard-token-v3-implementation"),
          swapRegistry: flap("swap-registry"),
          gateCollection: accountOf(fork, aorp),
          dividendTokens: [{ symbol: "Cake", token: erc20Of(fork, bscToken("Cake")) }],
        },
      ],
    },
  });
  const { launcher } = venue;
  if (launcher?.pin === undefined || launcher.pinStatus === undefined) {
    throw new Error("The venue launches no token.");
  }
  return { ...launcher, pin: launcher.pin, pinStatus: launcher.pinStatus };
}

// A fresh metadata CID: the Portal takes each launch's own.
function freshCid(seed: number): string {
  return `bafkreiforkflaplaunch${String(seed).padStart(6, "0")}${"a".repeat(32)}`;
}

/** A launch quoted, built from its quote and landed on the fork, step by step. */
export interface Landed {
  readonly token: Address;
  readonly salt: Hex | undefined;
  readonly steps: readonly TransactionReceipt[];
  readonly firstBuyOut: bigint | undefined;
}

export async function launchOn(fork: Fork, terms: LaunchTerms, seed: number): Promise<Landed> {
  const launcher = launcherOn(fork);
  const signal = new AbortController().signal;
  const quote = await launcher.quoteLaunch(terms, { signal });
  if (!quote.ok) {
    throw new Error(`Flap's quote refused the launch: ${quote.error}.`);
  }
  const options = { ...terms.options, ...accountSettings(fork, quote.value.settings) };
  const minOut =
    quote.value.firstBuyOut === undefined ? {} : { firstBuyMinOut: quote.value.firstBuyOut };
  const request = {
    ...terms,
    options,
    metadataUri: freshCid(seed),
    fee: quote.value.fee,
    ...minOut,
  };
  const built = builtLaunchOf(await launcher.buildLaunch(request, { signal }));
  const steps = await landAll(fork, built.steps);
  const [first] = built.steps;
  const lock = first === undefined ? undefined : launcher.decodeLaunchLock?.(first);
  const token = getAddress(built.token.split(":").at(-1) ?? "");
  const salt = lock?.ok === true ? saltOf(first) : undefined;
  return { token, salt, steps, firstBuyOut: quote.value.firstBuyOut };
}

// A worked-out account's address as its account id, as the engine adds it.
function accountSettings(
  fork: Fork,
  settings: Readonly<Record<string, string | number | boolean>> | undefined,
) {
  return Object.fromEntries(
    Object.entries(settings ?? {}).map(([name, value]) => [
      name,
      typeof value === "string" && value.startsWith("0x")
        ? accountOf(fork, getAddress(value))
        : value,
    ]),
  );
}

// The salt a lock step names: the first argument after its selector.
function saltOf(draft: TxDraft | undefined): Hex | undefined {
  const call = draft === undefined ? undefined : decodeEvmDraft(draft);
  return call?.ok === true ? `0x${call.value.data.slice(10, 74)}` : undefined;
}

/** One view of a launched token, its Portal or its tax processor, at the fork's head. */
interface ViewCall<T> {
  readonly name: string;
  readonly args?: readonly Hex[];
  /** What the view answers, which its answer is parsed by. */
  readonly answer: z.ZodType<T>;
}

/** Reads one view at `address`, its answer parsed by the call's schema. */
export async function read<T>(fork: Fork, address: Address, call: ViewCall<T>): Promise<T> {
  const data = encodeFunctionData({
    abi: readAbi,
    functionName: call.name,
    args: call.args ?? [],
  });
  const answer = await fork.client.call({ to: address, data });
  const decoded = decodeFunctionResult({
    abi: readAbi,
    functionName: call.name,
    data: answer.data ?? "0x",
  });
  return call.answer.parse(decoded);
}

/** A view's answer of an address, checksummed as viem writes it. */
export const addressAnswer: z.ZodType<Address> = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((value) => getAddress(value));
/** A view's answer of a `uint256`. */
export const wordAnswer: z.ZodType<bigint> = z.bigint();
/** A view's answer of a small whole number, such as a `uint16` tax rate. */
export const countAnswer: z.ZodType<number> = z.number().int();
/** A view's answer of several `uint256`, such as a tax processor's fee configuration. */
export const feesAnswer: z.ZodType<readonly bigint[]> = z.array(z.bigint()).readonly();

/** The salt a launch locked; a launch that locked none fails the test. */
export function lockedSaltOf(landed: Landed): Hex {
  if (landed.salt === undefined) {
    throw new Error("The launch locked no salt.");
  }
  return landed.salt;
}

/**
 * A launch of Fork Cat from the fork's account, with these settings, against the coin or `pair`,
 * with a first buy of `firstBuy` of it when given.
 */
export function termsOf(
  fork: Fork,
  options: LaunchTerms["options"],
  paired: { readonly firstBuy?: bigint; readonly pair?: AssetRef } = {},
): LaunchTerms {
  const wallet = accountOf(fork, fork.account);
  const pair = paired.pair ?? fork.chain.nativeAsset;
  const buy =
    paired.firstBuy === undefined ? {} : { firstBuy: { asset: pair, base: paired.firstBuy } };
  return {
    wallet,
    name: "Fork Cat",
    symbol: "FCAT",
    pair,
    ...buy,
    options,
    contracts: { portal: accountOf(fork, portal) },
  };
}

/** A taxed launch's settings as the engine fills them: 3% on a buy, 5% on a sale, for 30 days. */
export const taxedOptions = {
  tokenKind: "taxed",
  buyTaxBps: 300,
  sellTaxBps: 500,
  taxDays: 30,
  burnShareBps: 0,
  dividendShareBps: 0,
  liquidityShareBps: 0,
  saltLock: false,
  agentGate: false,
} as const;

/** A launched token's state on the Portal: its version and the asset it trades against. */
export interface PortalState {
  readonly tokenVersion: number;
  readonly quoteTokenAddress: Address;
}

const stateAnswer: z.ZodType<PortalState> = z.looseObject({
  tokenVersion: countAnswer,
  quoteTokenAddress: addressAnswer,
});

/** The launched token's state on the Portal. */
export async function stateOf(fork: Fork, token: Address): Promise<PortalState> {
  return read(fork, portal, { name: "getTokenV8Safe", args: [token], answer: stateAnswer });
}

/** A salt's lock on the Portal: who locked it, for which token version, and whether a launch used it. */
export interface SaltLock {
  readonly locker: Address;
  readonly tokenVersion: number;
  readonly isUsed: boolean;
}

const saltLockAnswer: z.ZodType<SaltLock> = z.strictObject({
  locker: addressAnswer,
  tokenVersion: countAnswer,
  isUsed: z.boolean(),
});

/** The Portal's lock of a salt. */
export async function saltLockOf(fork: Fork, salt: Hex): Promise<SaltLock> {
  return read(fork, portal, { name: "getSaltLock", args: [salt], answer: saltLockAnswer });
}

/** Buys `symbol` with BNB on PancakeSwap, for a first buy that spends it. */
export async function hold(fork: Fork, symbol: string): Promise<void> {
  const data = encodeFunctionData({
    abi: pancakeAbi,
    functionName: "swapExactETHForTokens",
    args: [0n, [bscToken("WBNB"), bscToken(symbol)], fork.account, 2n ** 40n],
  });
  const router = bscContract("pancakeswap", "v2-router");
  await fork.send({ from: fork.account, to: router, value: parseEther("0.1"), data });
}
