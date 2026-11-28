import { setTimeout as wait } from "node:timers/promises";
import {
  type AccountRef,
  type AssetRef,
  type ChainRegistry,
  type PriceSource,
  type RelaySender,
} from "@binference/chain";
import {
  createEvmNonceSource,
  createEvmReceiptReader,
  createEvmRelaySender,
  createEvmTxPreparer,
  createEvmTxSimulator,
  erc20AssetRef,
  evmAccountRef,
} from "@binference/chain-evm";
import { bscToken, type Fork, withFork } from "@binference/chain-evm/fork";
import {
  bpsSchema,
  type Clock,
  createIdSource,
  type Http,
  type Id,
  type IdSource,
  idSchema,
  type Random,
} from "@binference/core";
import {
  createMemoryLogger,
  createMemoryWorkspaceFiles,
  createSeededRandom,
  type MemoryLogger,
} from "@binference/core/testing";
import {
  createEngine,
  createVenueHost,
  type Engine,
  type EngineStores,
  type LimitsValues,
  noBreaker,
  type PositionStore,
  type WalletFactsSource,
} from "@binference/engine";
import { createExecutor, type RunningExecutor } from "@binference/engine/executor";
import { createSourceMarketReads } from "@binference/engine/market";
import { createSimulationCheck } from "@binference/engine/simulation";
import {
  createFakeCeilingEditor,
  createFakeWalletMaker,
  createFakePriceSource,
  createFakeRiskCheck,
  createFakeWalletFacts,
  createMemoryEngineStores,
  createMemoryPositionStore,
  testLimits,
  testWalletRecord,
} from "@binference/engine/testing";
import { createWalletQueue } from "@binference/engine/wallet-queue";
import { keccak256, toHex } from "viem";
import { selfHostedChains } from "../compose/open-engine-parts.js";
import { createSystemClock } from "../runtime/system-clock.js";
import { forkOwner } from "./fork-engine-basics.js";
import { forkCustody, forkTokenFacts, forkWallet, pancakeV2Venue } from "./fork-trading.js";
import { notingReceipts } from "./noting-receipts.js";

/** A key made from fixed words: the fork's own test wallet, which holds nothing on BSC. */
export const walletKey: `0x${string}` = keccak256(toHex("binference executor fork wallet"));
/** The rig's live agent. */
export const agent: Id<"agt"> = idSchema("agt").parse("agt_0190f1c2-3a4b-7c5d-8e6f-000000000043");
/** The agent's one wallet, whose key `walletKey` is. */
export const wallet: Id<"wal"> = idSchema("wal").parse("wal_0190f1c2-3a4b-7c5d-8e6f-000000000043");
/** The token the rig's swaps buy. */
export const usdt: `0x${string}` = bscToken("USDT");
/** The BNB a swap of the rig spends unless a test says otherwise. */
export const buyIn: bigint = 10n ** 16n;

/** The engine and executor of one fork test, on memory stores and the fork's BSC. */
export interface Rig {
  readonly engine: Engine;
  readonly stores: EngineStores;
  readonly positions: PositionStore;
  readonly custody: ReturnType<typeof forkCustody>;
  readonly sends: { readonly raw: string; readonly stored: readonly string[] }[];
  /** The latest block of each head the executor read, oldest first. */
  readonly heads: bigint[];
  readonly native: AssetRef;
  readonly bought: AssetRef;
  /** What the engine and its executor logged. */
  readonly logger: MemoryLogger;
}

/** The limits of a fork test's agents: a swap of the rig fits, and 0.002 BNB stays for gas. */
export function forkLimits(fork: Fork): LimitsValues {
  return {
    ...testLimits,
    slippageRegistryBps: bpsSchema.parse(100),
    gasReserve: [{ chain: fork.chain.ref, reserveBase: 2n * 10n ** 15n }],
    venues: ["pancakeswap"],
  };
}

/** What a noting sender records each send against: the store, the wallet and the list kept. */
export interface SendNotes {
  readonly stores: Pick<EngineStores, "transactions">;
  readonly account: AccountRef;
  readonly sends: Rig["sends"];
}

/**
 * A relay sender that notes, as each send begins, what the store held for the wallet, then sends
 * through `sender`: a fork test reads from the notes whether a transaction was stored first.
 */
export function notingSender(sender: RelaySender, notes: SendNotes): RelaySender {
  return {
    relays: sender.relays,
    async send(signed, call) {
      const query = { account: notes.account, fromNonce: 0, limit: 10 };
      const stored = await notes.stores.transactions.list(query, call);
      notes.sends.push({ raw: signed.raw, stored: stored.map(({ raw }) => raw) });
      return sender.send(signed, call);
    },
  };
}

// Sends through anvil as two relays, noting what the store held as each send began.
function forkSender(fork: Fork, rig: Pick<Rig, "stores" | "sends">, http: Http): RelaySender {
  const relays = [
    { name: "anvil-a", url: fork.rpcUrl },
    { name: "anvil-b", url: fork.rpcUrl },
  ];
  const clock = createSystemClock();
  const sender = createEvmRelaySender({ chain: fork.chain, relays, http, clock, timeoutMs: 5_000 });
  const account = evmAccountRef(fork.chain, forkWallet(walletKey).address);
  return notingSender(sender, { stores: rig.stores, account, sends: rig.sends });
}

/** What the rig's engine and executor share. */
interface RigParts {
  readonly fork: Fork;
  readonly clock: Clock;
  readonly chains: ChainRegistry;
  readonly stores: EngineStores;
  readonly positions: PositionStore;
  readonly custody: ReturnType<typeof forkCustody>;
  readonly prices: PriceSource;
  readonly wallets: WalletFactsSource;
  readonly ids: IdSource;
  readonly sends: Rig["sends"];
  readonly heads: Rig["heads"];
  readonly relayHttp: Http;
  readonly logger: MemoryLogger;
  /** Whether the engine and its executor fill live orders and rules; off unless a test says. */
  readonly liveOrderFills: boolean;
  /** What the engine makes webhook rule secrets from. */
  readonly secretRandom: Random;
}

async function partsOf(
  fork: Fork,
  run: { readonly relayHttp: Http; readonly liveOrderFills: boolean },
): Promise<RigParts> {
  const { relayHttp, liveOrderFills } = run;
  const clock = createSystemClock();
  const native = fork.chain.nativeAsset;
  const address = forkWallet(walletKey).address;
  await fork.call("anvil_setCode", [address, "0x"]);
  await fork.call("anvil_setBalance", [address, toHex(10n ** 18n)]);
  const account = evmAccountRef(fork.chain, address);
  const prices = createFakePriceSource(
    new Map([
      [native, { numerator: 600n, denominator: 10n ** 12n }],
      [erc20AssetRef(fork.chain, usdt), { numerator: 1n, denominator: 10n ** 12n }],
    ]),
  );
  const wallets = createFakeWalletFacts(new Map([[agent, [wallet]]]), {
    nativeBalanceBase: 10n ** 18n,
    ceilingPerTxNativeBase: 10n ** 18n,
    feePerGasNativeBase: 10n ** 9n,
    networkFeeCapNativeBase: 10n ** 9n,
    recentOutflows: [],
  });
  const stores = createMemoryEngineStores();
  // A live order or rule is held in the agent's wallet as setup stores it.
  if (liveOrderFills) {
    const held = { id: wallet, agentId: agent, label: "main", createdAtMs: clock.now() } as const;
    stores.install.addWallet(testWalletRecord(held));
  }
  return {
    fork,
    clock,
    chains: selfHostedChains(),
    stores,
    positions: createMemoryPositionStore(),
    custody: forkCustody(wallet, account, walletKey),
    prices,
    wallets,
    ids: createIdSource({ clock, random: createSeededRandom(43) }),
    sends: [],
    heads: [],
    relayHttp,
    logger: createMemoryLogger({ subsystem: "engine" }),
    liveOrderFills,
    secretRandom: createSeededRandom(45),
  };
}

function executorOf(parts: RigParts): RunningExecutor {
  const { fork, stores, clock } = parts;
  const { rpc, chain } = fork;
  const finality = { kind: "finalized_tag" } as const;
  return createExecutor({
    ...parts,
    venues: [pancakeV2Venue(fork, fork.chain.nativeAsset)],
    queue: createWalletQueue({
      transactions: stores.transactions,
      nonces: createEvmNonceSource({ rpc, chain }),
      clock,
    }),
    sending: new Map([
      [
        chain.ref,
        {
          preparer: createEvmTxPreparer({ rpc, chain, networkFeeCapWeiPerGas: 10n ** 10n }),
          sender: forkSender(fork, parts, parts.relayHttp),
          receipts: notingReceipts(createEvmReceiptReader({ rpc, chain, finality }), parts.heads),
        },
      ],
    ]),
    publish: () => undefined,
  });
}

function engineOf(parts: RigParts, executor: RunningExecutor): Engine {
  const { fork, chains, clock } = parts;
  const { rpc, chain } = fork;
  const host = createVenueHost({
    venues: [pancakeV2Venue(fork, chain.nativeAsset)],
    chains,
    clock,
    callTimeoutMs: 15_000,
  });
  return createEngine({
    ...parts,
    breaker: noBreaker,
    ceilings: createFakeCeilingEditor({ clock }),
    walletMaker: createFakeWalletMaker({ clock, chain: chain.ref, family: "evm" }),
    host,
    risk: createFakeRiskCheck({ chains, clock }),
    simulator: createSimulationCheck({
      simulator: createEvmTxSimulator({ rpc, chain }),
      chains,
      clock,
      venues: host,
    }),
    chainSimulator: createEvmTxSimulator({ rpc, chain }),
    executor,
    // The rig trades on a fork; it reads no market data.
    marketReads: createSourceMarketReads({ sources: [], clock, timeoutMs: 5_000 }),
    isLocked: () => false,
    canPrice: async () => await Promise.resolve(true),
    readTokenFacts: forkTokenFacts(fork),
    workspace: createMemoryWorkspaceFiles(clock),
    paperBalances: [],
    random: createSeededRandom(44),
    publish: () => undefined,
    ...forkOwner,
  });
}

async function rigOf(
  fork: Fork,
  run: { readonly relayHttp: Http; readonly liveOrderFills: boolean },
): Promise<Rig> {
  const parts = await partsOf(fork, run);
  const engine = engineOf(parts, executorOf(parts));
  await parts.stores.agents.create(
    {
      id: agent,
      name: "fork",
      mode: "live",
      locale: "en",
      models: {},
      notifications: {},
      atMs: parts.clock.now(),
      limits: forkLimits(fork),
      approvalMode: "manual",
      sendLevel: 0,
      bySurface: "cli",
    },
    { signal: AbortSignal.timeout(5_000) },
  );
  const { stores, positions, custody, sends, heads, logger } = parts;
  const native = fork.chain.nativeAsset;
  const bought = erc20AssetRef(fork.chain, usdt);
  return { engine, stores, positions, custody, sends, heads, native, bought, logger };
}

/** Mines blocks in the background, as BSC would, until the signal stops it. */
export function startMining(fork: Fork, signal: AbortSignal): Promise<void> {
  const mine = async (): Promise<void> => {
    if (signal.aborted) {
      return;
    }
    await fork.call("anvil_mine", ["0x10"]);
    await wait(150, undefined, { signal }).catch(() => undefined);
    await mine();
  };
  return mine();
}

/** How a fork test's rig runs: the Http its relays send through, and whether blocks come alone. */
export interface ForkRigOptions {
  readonly relayHttp?: (http: Http) => Http;
  /** Blocks are mined in the background from the start; when false, only as the test mines. */
  readonly isMining?: boolean;
  /** Whether the engine and its executor fill live orders and rules. */
  readonly liveOrderFills?: boolean;
}

/**
 * Runs `test` with a fresh rig on the suite's fork, mining in the background unless the options
 * say otherwise, and undoes the test's changes to the fork afterwards.
 */
export async function onFork(
  signal: AbortSignal,
  options: ForkRigOptions,
  test: (rig: Rig, fork: Fork) => Promise<void>,
): Promise<void> {
  await withFork(signal, async (fork) => {
    const relayHttp = options.relayHttp?.(fork.http) ?? fork.http;
    const rig = await rigOf(fork, { relayHttp, liveOrderFills: options.liveOrderFills === true });
    const miner = new AbortController();
    const mining = options.isMining === false ? Promise.resolve() : startMining(fork, miner.signal);
    try {
      await test(rig, fork);
    } finally {
      miner.abort();
      await mining;
    }
  });
}
