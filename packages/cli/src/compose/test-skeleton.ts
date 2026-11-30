import {
  type ChainDefinition,
  type ChainRegistry,
  type AccountRef,
  accountRefSchema,
  type Amount,
  chainRefSchema,
  createChainRegistry,
  type TxSimulator,
  type Venue,
} from "@binference/chain";
import { createEvmFamily, createEvmSigningScheme } from "@binference/chain-evm";
import {
  createFakeChainDefinition,
  createFakeFamily,
  createFakeSigner,
  createFakeSigningScheme,
  createFakeVenue,
} from "@binference/chain/testing";
import { bsc } from "@binference/chains";
import { BinferenceError, idSchema } from "@binference/core";
import {
  createManualClock,
  createMemoryLogger,
  createMemoryWorkspaceFiles,
  createScriptedHttp,
  createSeededRandom,
  type ManualClock,
  type MemoryLogger,
} from "@binference/core/testing";
import { noBreaker, noQuotas, type PositionStore, sha256Hex } from "@binference/engine";
import {
  createFakeExecutor,
  createFakePriceSource,
  createFakeWalletFacts,
  createFakeTokenFacts,
  createFakeCeilingEditor,
  createFakeWalletExporter,
  createFakeWalletMaker,
  createMemoryEngineStores,
  createMemoryPositionStore,
  type MemoryEngineStores,
  createQuoteSimulator,
  type FakeExecutor,
  testAgent,
  testAgentDraft,
  testCoin,
  testNowMs,
  testWallet,
  testWalletRecord,
} from "@binference/engine/testing";
import type { OwnerInfo } from "@binference/protocol";
import { sealTo } from "../export/key-recipient.js";
import { createSystemRandom } from "../runtime/system-random.js";
import { composeCloudTestRoot } from "./cloud-test-root.js";
import { type ComposedEngine, composeEngine, type ComposeEngineOptions } from "./compose-engine.js";
import type { TelegramParts } from "./compose-telegram.js";
import { composeListedMcp, type ListedMcpStep } from "./listed-mcp-offer.js";
import { type LoopbackServing, serveOnLoopback } from "./loopback-serving.js";
import { selfHostedMarketReads, selfHostedSources } from "./market-reads.js";
import type { EngineParts, ProfileParts } from "./profile-parts.js";
import { readyEngineOperations } from "./ready-engine-operations.js";
import { selfHostedRiskSources } from "./risk-sources.js";
import { skeletonRiskOf, skeletonWalletFacts } from "./skeleton-facts.js";

/** The secrets of the CLI token, with every scope, and of the MCP token, with read and propose. */
export const skeletonSecrets: Readonly<Record<"cli" | "mcp", string>> = {
  cli: `bnt_${"1".repeat(43)}`,
  mcp: `bnt_${"2".repeat(43)}`,
};

const account: AccountRef = accountRefSchema.parse("fake:1:0x0000000c");
// $600 a coin: 600 dollars in micro-dollars for 10^18 base units.
const coinPrice = { numerator: 600_000_000n, denominator: 10n ** 18n };
const wallets = new Map([[testWallet, account]]);
// The test agent's one wallet, as setting up an install stores it.
const walletRecord = testWalletRecord({
  id: testWallet,
  agentId: testAgent,
  label: "Main",
  createdAtMs: testNowMs - 1_000,
});

/** The test wallet's private key, which the self-hosted skeleton's custody exports, sealed. */
export const skeletonWalletKey: string = `0x${"5e".repeat(32)}`;

function withTestWallet<Stores extends MemoryEngineStores>(stores: Stores): Stores {
  stores.install.addWallet(walletRecord);
  return stores;
}
const live = (): { readonly signal: AbortSignal } => ({ signal: AbortSignal.timeout(10_000) });

/** The profile parts a skeleton runs on: the engine's, and a catalog of MCP listings or none. */
export type SkeletonParts = EngineParts & Pick<ProfileParts, "listedMcp">;

/** A composition the skeleton runs on: its name and how its profile parts are made. */
export interface SkeletonComposition {
  readonly name: string;
  readonly parts: () => SkeletonParts;
}

/**
 * The skeleton's chains: the fake chain and BNB Smart Chain, whose registries give each venue's
 * contracts a ceiling lists.
 */
export function skeletonChains(): ChainRegistry {
  return createChainRegistry({
    chains: [createFakeChainDefinition(), bsc],
    families: [createFakeFamily(), createEvmFamily()],
    signingSchemes: [createFakeSigningScheme(), createEvmSigningScheme()],
  });
}

/** The two compositions: the self-hosted one and the Cloud-shaped test root. */
export const skeletonCompositions: readonly SkeletonComposition[] = [
  {
    // The self-hosted root's custody and Chainlink price adapters stand in as fakes here.
    name: "self-hosted",
    parts: () => {
      const held = new Map(wallets);
      const clock = createManualClock(testNowMs);
      const ceilings = createFakeCeilingEditor({ clock, chains: skeletonChains() });
      const keys = new Map([[walletRecord.custodyWalletId, skeletonWalletKey]]);
      return {
        exporter: createFakeWalletExporter({ keys, seal: sealTo }),
        custody: createFakeSigner(held),
        ceilings,
        walletMaker: createFakeWalletMaker({
          clock,
          chain: chainRefSchema.parse("fake:1"),
          family: "fake",
          ceilings,
          onMade: (wallet, made) => held.set(wallet, made),
        }),
        stores: withTestWallet(createMemoryEngineStores()),
        prices: createFakePriceSource(new Map([[testCoin, coinPrice]])),
        // The self-hosted sources, over outbound HTTP that reaches no host.
        riskSources: selfHostedRiskSources(createScriptedHttp([])),
        marketReads: selfHostedMarketReads(
          selfHostedSources({ http: createScriptedHttp([]), clock }),
          clock,
        ),
        quotas: noQuotas,
        breaker: noBreaker,
      };
    },
  },
  {
    name: "Cloud-shaped",
    parts: () => {
      const root = composeCloudTestRoot({ wallets });
      withTestWallet(root.stores);
      root.prices.publishPrice({ asset: testCoin, price: coinPrice, atMs: testNowMs });
      return root;
    },
  },
];

async function addToken(
  parts: Pick<EngineParts, "stores">,
  kind: "cli" | "mcp",
  n: number,
): Promise<void> {
  const scopes =
    kind === "cli"
      ? (["read", "propose", "chat", "confirm", "loosen", "admin"] as const)
      : (["read", "propose"] as const);
  const id = idSchema("tok").parse(`tok_0190f1c2-3a4b-7c5d-8e6f-00000000000${String(n)}`);
  const secretHash = sha256Hex(skeletonSecrets[kind]);
  await parts.stores.access.addToken(
    { id, label: kind, kind, scopes, secretHash, createdAtMs: 0 },
    live(),
  );
}

/** Stores the CLI token, with every scope, and the MCP token, whose secrets the skeleton knows. */
export async function addSkeletonTokens(parts: Pick<EngineParts, "stores">): Promise<void> {
  await addToken(parts, "cli", 1);
  await addToken(parts, "mcp", 2);
}

// The engine's test agent, on paper in manual mode, the CLI token and the MCP token.
async function seed(parts: EngineParts): Promise<void> {
  const created = await parts.stores.agents.create(testAgentDraft(), live());
  if (!created.ok) {
    throw new BinferenceError({ code: "test.seed_failed", message: "The agent is stored." });
  }
  await addSkeletonTokens(parts);
}

/** The engine and its server on the profile parts, with what a test reads and drives. */
export interface ComposedSkeleton {
  readonly parts: SkeletonParts;
  readonly composed: ComposedEngine;
  readonly clock: ManualClock;
  readonly positions: PositionStore;
  /** Stands in for the wallet queue: what reached it. */
  readonly executor: FakeExecutor;
  /** What the engine, its server and the bot logged. */
  readonly logger: MemoryLogger;
  /**
   * The profile parts' listed MCP servers, whose switch the engine took: a test that runs a
   * runtime begins it with the runtime's supervisor, and the skeleton's close stops it.
   */
  readonly listedMcp: ListedMcpStep;
}

/** The engine, its server, an IPC stand-in and a CLI client, in one process. */
export interface Skeleton extends ComposedSkeleton, LoopbackServing {}

/** What a skeleton adds to its profile parts. */
export interface SkeletonOptions {
  /** The owner's bot; without it the skeleton serves no Telegram. */
  readonly telegram?: TelegramParts;
  /** The venues the engine trades on; the fake venue alone when left out. */
  readonly venues?: readonly Venue[];
  /** Chains the engine knows besides the fake chain, such as BNB Smart Chain. */
  readonly chains?: readonly ChainDefinition[];
  /** The fake chain under other names and tokens; `createFakeChainDefinition` when left out. */
  readonly fakeChain?: ChainDefinition;
  /** What a reset paper portfolio starts with; one coin when left out. */
  readonly paperBalances?: readonly Amount[];
  /** What each account holds; nothing when left out. */
  readonly held?: ReadonlyMap<AccountRef, readonly Amount[]>;
  /** Runs a rescue's sends and the token round trips; nothing runs when left out. */
  readonly chainSimulator?: TxSimulator;
  /** The owner's language and timezone now; English in UTC when left out. */
  readonly owner?: () => OwnerInfo;
  /** The handlers only the owner's bot runs, such as the owner's language change. */
  readonly ownerChat?: ComposeEngineOptions["ownerChat"];
  /** The HTTP listener with the console's files; the server serves IPC only when left out. */
  readonly browser?: Pick<ComposeEngineOptions, "http" | "consoleFiles">;
  /** Browser push; the engine sends no browser a card when left out. */
  readonly webPush?: ComposeEngineOptions["webPush"];
  /** The agent runtime's running turns; none started when left out. */
  readonly turns?: ComposeEngineOptions["turns"];
  /** Handlers the test adds, such as the routed operations over a runtime of its own. */
  readonly handlers?: ComposeEngineOptions["handlers"];
  /** What tokens the registry does not list answer on chain; `UNL`, 18 decimals when left out. */
  readonly tokenFacts?: ComposeEngineOptions["readTokenFacts"];
  /** The chains a bridge delivers to, where an address may be saved too; none when left out. */
  readonly destinations?: ComposeEngineOptions["destinations"];
  /** The identity registries and the release version; nothing registers when left out. */
  readonly identity?: ComposeEngineOptions["identity"];
  /** The agents' workspace files; in memory when left out. */
  readonly workspace?: ComposeEngineOptions["workspace"];
  /** Whether a launch feed runs, whose stored launches `market/scan` reads; none when left out. */
  readonly launchFeed?: boolean;
  /** Whether a community plugin is on (decision 0350); none when left out. */
  readonly communityPluginsOn?: () => boolean;
  /** Whether a token a launch makes holds code yet; without it the engine launches nothing. */
  readonly readTokenCode?: ComposeEngineOptions["readTokenCode"];
}

// The owner's bot and the handlers it alone runs, the HTTP listener with the console's files,
// browser push, the runtime's running turns, the destinations and the identity registries, when
// the options name them.
function surfacesOf(
  options: SkeletonOptions,
): Pick<
  ComposeEngineOptions,
  | "telegram"
  | "ownerChat"
  | "http"
  | "consoleFiles"
  | "webPush"
  | "turns"
  | "destinations"
  | "identity"
> {
  const { telegram, ownerChat, webPush, turns, destinations, identity } = options;
  return {
    ...(destinations === undefined ? {} : { destinations }),
    ...(identity === undefined ? {} : { identity }),
    ...(telegram === undefined ? {} : { telegram }),
    ...(turns === undefined ? {} : { turns }),
    ...(ownerChat === undefined ? {} : { ownerChat }),
    ...(webPush === undefined ? {} : { webPush }),
    ...options.browser,
  };
}

// The launch feed when the options ask for one, whether a community plugin is on, and the listed
// MCP step's switch when the profile parts hold listings.
function switchesOf(
  options: SkeletonOptions,
  listedMcp: ListedMcpStep,
): Pick<ComposeEngineOptions, "launchFeed" | "communityPluginsOn" | "listedMcpOn"> {
  const communityPluginsOn = options.communityPluginsOn ?? (() => false);
  const { listedMcpOn } = listedMcp;
  const listed = listedMcpOn === undefined ? {} : { listedMcpOn };
  return options.launchFeed === true
    ? { launchFeed: true, communityPluginsOn, ...listed }
    : { communityPluginsOn, ...listed };
}

/**
 * Composes the engine on the profile parts with its agent and tokens stored: the fake chain and
 * venue, a quote simulator, a manual clock and `engine/status` with no health signal. Nothing
 * listens yet.
 */
export async function composeSkeleton(
  parts: SkeletonParts,
  options: SkeletonOptions = {},
): Promise<ComposedSkeleton> {
  await seed(parts);
  const clock = createManualClock(testNowMs);
  const chains = createChainRegistry({
    chains: [options.fakeChain ?? createFakeChainDefinition(), ...(options.chains ?? [])],
    families: [createFakeFamily(), createEvmFamily()],
    signingSchemes: [createFakeSigningScheme(), createEvmSigningScheme()],
  });
  const positions = createMemoryPositionStore();
  const executor = createFakeExecutor();
  const logger = createMemoryLogger({ subsystem: "engine" });
  const listedMcp = composeListedMcp(parts, logger);
  const ready = readyEngineOperations(
    parts.stores,
    options.communityPluginsOn,
    listedMcp.listedMcpOn,
  );
  const composed = composeEngine(parts, {
    chains,
    venues: options.venues ?? [createFakeVenue()],
    simulator: createQuoteSimulator(() => undefined),
    risk: skeletonRiskOf(options.chainSimulator),
    wallets: createFakeWalletFacts(
      new Map([[testAgent, [testWallet]]]),
      skeletonWalletFacts,
      options.held,
    ),
    executor,
    positions,
    canPrice: async () => await Promise.resolve(true),
    ...switchesOf(options, listedMcp),
    readTokenFacts: options.tokenFacts ?? createFakeTokenFacts().read,
    ...(options.readTokenCode === undefined ? {} : { readTokenCode: options.readTokenCode }),
    workspace: options.workspace ?? createMemoryWorkspaceFiles(clock),
    paperBalances: options.paperBalances ?? [{ asset: testCoin, base: 10n ** 18n }],
    version: "2026.10.0",
    owner: options.owner ?? (() => ({ locale: "en", timezone: "UTC" })),
    handlers: { ...ready, ...options.handlers },
    ...surfacesOf(options),
    clock,
    random: createSeededRandom(7),
    webhooks: { secretRandom: createSystemRandom() },
    logger,
  });
  return { parts, composed, clock, positions, executor, logger, listedMcp };
}

/**
 * Starts the composed skeleton behind a loopback TCP stand-in for IPC, with a CLI client signed
 * in through the access store.
 */
export async function startSkeleton(
  parts: SkeletonParts,
  options: SkeletonOptions = {},
): Promise<Skeleton> {
  const skeleton = await composeSkeleton(parts, options);
  const served = await serveOnLoopback(skeleton.composed, {
    clock: skeleton.clock,
    cliSecret: skeletonSecrets.cli,
  });
  const close = async (): Promise<void> => {
    skeleton.listedMcp.stop();
    await served.close();
  };
  return { ...skeleton, ...served, close };
}
