import {
  type ChainRef,
  type ChainRegistry,
  chainRefSchema,
  createChainRegistry,
  type PoolHookDefinition,
  type PriceFeedDefinition,
  type RatePriceDefinition,
  type Venue,
} from "@binference/chain";
import { createEvmFamily, createEvmSigningScheme } from "@binference/chain-evm";
import {
  bsc,
  bscPoolHooks,
  bscPriceFeeds,
  bscRatePrices,
  bscUnboundFirstBuys,
} from "@binference/chains";
import { BinferenceError, err, ok, type Result, type Secret } from "@binference/core";
import type { EngineStores, PositionStore, RiskCacheStore } from "@binference/engine";
import type { BackupFailure } from "@binference/engine/backups";
import { ensurePrivateFolder, openLogFile, type Platform } from "@binference/platform";
import type { RuntimeSettings } from "@binference/runtime";
import type { ConsoleFiles, ProtocolServer, ServerAddress } from "@binference/server";
import {
  createSqliteBackupStore,
  createSqliteEngineStores,
  createSqlitePositionStore,
  createSqliteRiskCacheStore,
  engineWorker,
  openDatabase,
} from "@binference/store";
import type { BinferenceConfig } from "../config/schema/config.schema.js";
import type { SecretReader } from "../config/secrets/secret-reader.js";
import type { ConfigOutcome } from "../config/validate-config.js";
import { createFileLogger, type EngineLogger } from "../logging/file-logger.js";
import type { CliHost } from "../program/cli-host.js";
import type { WebPushKey } from "../web-push/web-push-key.js";
import type { ChainReads } from "./chain-reads.js";
import type { Closers } from "./closers.js";
import { type BackupSources, backUpBeforeMigration, backupPartsOf } from "./compose-backups.js";
import type { ComposeEngineOptions } from "./compose-engine.js";
import type { SetUpInstall } from "./compose-lock.js";
import type { ConfigCell } from "./config-cell.js";
import type { ConfigReloadLink } from "./config-reload-link.js";
import { engineEndpoint, engineLogFile } from "./engine-locations.js";
import type { OpenedBot } from "./open-bot.js";
import type { ProxyCell } from "./proxy-cell.js";
import type { ReadVenues } from "./read-venues.js";
import { selfHostedSignIns } from "./self-hosted-sign-ins.js";

/** One start while its parts open: each part adds what closes it. */
export interface Opening {
  readonly host: CliHost;
  readonly platform: Platform;
  readonly closers: Closers;
  /** The start's deadline. */
  readonly signal: AbortSignal;
}

/** What the engine is built from once the config, the log and the store are open. */
export interface Opened {
  /** The config the engine started with: what a part that copies a key at start reads. */
  readonly config: BinferenceConfig;
  /** The config as reloaded, for the parts that read a key on each use (decision 0118). */
  readonly settings: ConfigCell;
  /** Reads the config again in the same layers, as a reload does. */
  readonly readConfig: (signal: AbortSignal) => Promise<ConfigOutcome>;
  /** Reads the config in the same layers with the file's text given, as a change checks it. */
  readonly readConfigFrom: (text: string, signal: AbortSignal) => Promise<ConfigOutcome>;
  /** The reload path a change of `config.json5` goes through, once the reload starts. */
  readonly configReload: ConfigReloadLink;
  readonly log: OpenedLog;
  readonly stores: OpenedStores;
  /** The install, or `undefined` before `binference init` set it up. */
  readonly install: SetUpInstall | undefined;
  /** The owner's tracing RPC of each chain config names one for, read from its secret. */
  readonly tracers: ReadonlyMap<ChainRef, string>;
  /** The owner's WebSocket RPC of each chain config names one for, which pushes new blocks. */
  readonly headSockets: ReadonlyMap<ChainRef, string>;
  /** The chains this binference serves. */
  readonly chains: ChainRegistry;
  /**
   * Each enabled chain's reads: one RPC failover a chain's prices, wallet facts, simulations,
   * sends and venues share, so they share its endpoints' health.
   */
  readonly reads: ReadonlyMap<ChainRef, ChainReads>;
  /** The venues it quotes on, their keys read. */
  readonly venues: readonly Venue[];
  /** Reads the venues' keys again after a reload changed them (decision 0230). */
  readonly followVenues: ReadVenues["followReload"];
  /** The owner's Relay API key, or `undefined` for a keyless Relay (decision 0322). */
  readonly relayKey: Secret | undefined;
  /** The owner's bot, or `undefined` when its token could not be read. */
  readonly bot: OpenedBot | undefined;
  /** What the agent runtime starts with, its keys read from their secret sources. */
  readonly runtime: RuntimeSettings;
  /** Reads config's secret sources, again at a reload for the parts that follow it. */
  readonly secrets: SecretReader;
  /** The owner's proxy setting in force, which a reload of `network` reads again. */
  readonly proxy: ProxyCell;
  /** The console's built files, or `undefined` when the engine serves no console. */
  readonly consoleFiles: ConsoleFiles | undefined;
  /** The VAPID key of browser push, or `undefined` when `keys/` holds one it cannot read. */
  readonly webPushKey: WebPushKey | undefined;
}

/** The engine's logger, its file, and whether the file lost lines. */
export interface OpenedLog {
  readonly logger: EngineLogger;
  readonly file: string;
  readonly hasFailed: () => boolean;
}

/** Where the engine listens. */
export interface Listening {
  readonly http: ServerAddress;
  /** The socket path or pipe name. */
  readonly ipc: string;
}

const mebibyte = 1024 * 1024;
const dayMs = 86_400_000;

/**
 * Opens `logs/engine.log` with the size and age limits and the logger on it writing from the level
 * the config cell holds at each write (decision 0230).
 */
export async function openEngineLog(opening: Opening, settings: ConfigCell): Promise<OpenedLog> {
  const { platform, host } = opening;
  await ensurePrivateFolder(platform.stateFolder.logs, {
    permissions: platform.permissions,
    signal: opening.signal,
  });
  const state = { failed: false };
  const file = engineLogFile(platform);
  const logFile = openLogFile({
    file,
    maxBytes: () => settings.current().logging.maxFileMb * mebibyte,
    keepMs: () => settings.current().logging.keepDays * dayMs,
    clock: host.clock,
    onError: () => {
      state.failed = true;
    },
  });
  const logger = createFileLogger({
    file: logFile,
    level: () => settings.current().logging.level,
    clock: host.clock,
    subsystem: "engine",
  });
  opening.closers.add("logs", async () => logger.close());
  return { logger, file, hasFailed: () => state.failed };
}

/** The store ports on `engine.sqlite`: the engine's, the risk step's cache and the positions. */
interface OpenedStores extends EngineStores {
  readonly riskCache: RiskCacheStore;
  /** Executions, arrivals, departures and the positions they move, paper and live. */
  readonly positions: PositionStore;
  /** The record of each backup, and the database a backup snapshots. */
  readonly backups: BackupSources;
}

/**
 * The stores, or why `engine.sqlite` did not open: its integrity check, or the backup a migration
 * waits for.
 */
export type OpenedStoresOutcome =
  | { readonly ok: true; readonly stores: OpenedStores }
  | { readonly ok: false; readonly refusal: "store_damaged" }
  | { readonly ok: false; readonly refusal: "backup_failed"; readonly reason: BackupFailure };

/**
 * Opens `engine.sqlite` on its store workers, backs it up when a migration is ahead, applies its
 * migrations and checks its integrity. Answers the store ports, or why it stopped: a backup before
 * a migration that failed, so the migration never ran, or a failed integrity check.
 */
export async function openEngineStores(
  opening: Opening,
  parts: { readonly logger: EngineLogger; readonly config: BinferenceConfig },
): Promise<OpenedStoresOutcome> {
  const { logger } = parts;
  const database = await openDatabase({
    file: opening.platform.stateFolder.engineDatabase,
    worker: engineWorker,
    execArgv: opening.host.workerExecArgv ?? [],
    signal: opening.signal,
  });
  opening.closers.add("store", async () => database.close());
  const stores = createSqliteEngineStores(database);
  const backups = { database, install: stores.install, backups: createSqliteBackupStore(database) };
  const backing = backupPartsOf(opening, backups, logger);
  const backedUp = await backUpBeforeMigration(backing, parts.config, opening.signal);
  if (!backedUp.ok) {
    return { ok: false, refusal: "backup_failed", reason: backedUp.error };
  }
  await database.migrate({ signal: opening.signal });
  logger.info("store.migrated");
  const integrity = await database.checkIntegrity({ signal: opening.signal });
  if (!integrity.ok) {
    logger.error("store.integrity_failed");
    return { ok: false, refusal: "store_damaged" };
  }
  const opened = {
    ...stores,
    riskCache: createSqliteRiskCacheStore(database),
    positions: createSqlitePositionStore(database),
    backups,
  };
  return { ok: true, stores: opened };
}

/** The chains this binference serves: BSC on the EVM family. */
export function selfHostedChains(): ChainRegistry {
  return createChainRegistry({
    chains: [bsc],
    families: [createEvmFamily()],
    signingSchemes: [createEvmSigningScheme()],
  });
}

/** The pool hooks routes may pass on each chain this binference serves (decision 0214). */
export function selfHostedPoolHooks(): ReadonlyMap<ChainRef, readonly PoolHookDefinition[]> {
  return new Map([[chainRefSchema.parse(bsc.id), bscPoolHooks]]);
}

/**
 * The launchpads whose create call runs a launch's first buy with no minimum, on each chain this
 * binference serves, as the registry names them (decision 0270).
 */
export function selfHostedUnboundFirstBuys(): ReadonlyMap<ChainRef, readonly string[]> {
  return new Map([[chainRefSchema.parse(bsc.id), bscUnboundFirstBuys]]);
}

/**
 * What the engine reads of the registry: its chains, the launchpads whose create call runs a
 * launch's first buy with no minimum (decision 0270), and the launchpads' sign-ins (decision
 * 0477).
 */
export function registryParts(
  chains: ChainRegistry,
): Pick<ComposeEngineOptions, "chains" | "unboundFirstBuys" | "signIns"> {
  return { chains, unboundFirstBuys: selfHostedUnboundFirstBuys(), signIns: selfHostedSignIns() };
}

/** The Chainlink feeds of each chain this binference serves, as the registry names them. */
export function selfHostedFeeds(): ReadonlyMap<ChainRef, readonly PriceFeedDefinition[]> {
  return new Map([[chainRefSchema.parse(bsc.id), bscPriceFeeds]]);
}

/**
 * The tokens of each chain this binference serves that the registry prices at the coin's price
 * times their own contract's rate (decision 0328).
 */
export function selfHostedRatePrices(): ReadonlyMap<ChainRef, readonly RatePriceDefinition[]> {
  return new Map([[chainRefSchema.parse(bsc.id), bscRatePrices]]);
}

/**
 * Listens for the protocol: first on the engine's IPC endpoint, then on the HTTP listener.
 * Answers `ipc_in_use` while another engine holds the endpoint and `port_taken` when the port is.
 */
export async function listenForProtocol(
  opening: Opening,
  server: ProtocolServer,
): Promise<Result<Listening, "ipc_in_use" | "port_taken">> {
  const endpoint = engineEndpoint(opening.platform);
  const bound = await endpoint.bind({
    signal: opening.signal,
    onSocket: (socket) => server.acceptIpc(socket),
  });
  if (!bound.ok) {
    return err("ipc_in_use");
  }
  opening.closers.add("ipc", async () => bound.value.close());
  opening.closers.add("server", async () => server.close());
  try {
    const http = await server.start(opening.signal);
    if (http === undefined) {
      throw new BinferenceError({
        code: "cli.no_listener",
        message: "The protocol server has no HTTP listener.",
      });
    }
    return ok({ http, ipc: endpoint.address });
  } catch (error) {
    if (error instanceof BinferenceError && error.code === "server.listen_failed") {
      return err("port_taken");
    }
    throw error;
  }
}
