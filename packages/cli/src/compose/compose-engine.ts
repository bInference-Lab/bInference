import type { Amount, ChainRef, ChainRegistry, TxSimulator, Venue } from "@binference/chain";
import type { SignInTemplate } from "@binference/chain/sign-in";
import {
  type Clock,
  createIdSource,
  type Id,
  type IdSource,
  type Logger,
  type Random,
} from "@binference/core";
import {
  createEngine,
  createLaunchHost,
  createVenueHost,
  type Engine,
  type EngineOptions,
  type EnginePush,
  type Executor,
  type PositionStore,
  type RiskCacheStore,
  type Simulator,
  type LaunchHost,
  type VenueHost,
  type WalletFactsSource,
} from "@binference/engine";
import {
  createRunningTurns,
  createUploadShelf,
  markRuntimeTurns,
  type RunningTurns,
  type UploadShelf,
} from "@binference/engine/chat";
import type { HeldWallet } from "@binference/engine/executor";
import { isNoticeMutedFor } from "@binference/engine/notices";
import { createRiskCheck, type RiskCheck } from "@binference/engine/risk";
import type { EngineHandlerTable } from "@binference/engine/surfaces";
import type { EngineState, OwnerInfo } from "@binference/protocol";
import {
  type ConsoleFiles,
  type HttpListenOptions,
  type ProtocolServer,
  telegramCredentialOf,
} from "@binference/server";
import { createTypingPace } from "@binference/telegram";
import type { WebPushRelay } from "../web-push/web-push-relay.js";
import { accessHandlersOf } from "./access-handlers.js";
import { composeServer } from "./compose-server.js";
import { type ComposedTelegram, composeTelegram, type TelegramParts } from "./compose-telegram.js";
import { composeWebPush, type WebPushParts } from "./compose-web-push.js";
import { consoleOriginCell } from "./console-origin.js";
import { agentPartsOf, type EngineAgentParts } from "./engine-agent-parts.js";
import { chainPartsOf, type EngineChainParts } from "./engine-chain-parts.js";
import { createNoticeLog, type NoticeLog } from "./notice-log.js";
import type { EngineParts } from "./profile-parts.js";
import { sendToEach } from "./send-to-each.js";

/** What the token risk step runs on besides the venue host. */
interface RiskParts {
  readonly cache: RiskCacheStore;
  /** How long a source's report holds: config's `risk.cacheTtlSec`, in milliseconds. */
  readonly cacheTtlMs: () => number;
  /** Runs the round trip's legs, and a rescue's sends, unsent on the chain's latest state. */
  readonly simulator: TxSimulator;
}

/** What the engine and its protocol server are built from besides the profile parts. */
export interface ComposeEngineOptions extends EngineChainParts, EngineAgentParts {
  readonly chains: ChainRegistry;
  /**
   * The launchpads the registry lists, on each chain, as running a launch's first buy inside its
   * create call with no minimum (decision 0270); none when absent.
   */
  readonly unboundFirstBuys?: ReadonlyMap<ChainRef, readonly string[]>;
  /** The registry's launchpad sign-in templates on each chain (decision 0477); none when absent. */
  readonly signIns?: ReadonlyMap<ChainRef, readonly SignInTemplate[]>;
  /** Every venue the engine may use; the venue host checks their declarations at once. */
  readonly venues: readonly Venue[];
  readonly simulator: Simulator;
  readonly risk: RiskParts;
  readonly wallets: WalletFactsSource;
  /** Takes each confirmed live intent onto its wallet's queue. */
  readonly executor: Executor;
  /** The wallets the executor's stuck steps hold now, which the daily summary counts. */
  readonly heldWallets?: () => readonly HeldWallet[];
  /** Executions, arrivals and positions, the paper portfolio's too. */
  readonly positions: PositionStore;
  /** What a paper portfolio starts with: config's `defaults.paper.balances`, resolved to assets. */
  readonly paperBalances: readonly Amount[];
  /** The engine's release, for `ready`. */
  readonly version: string;
  /** The owner's language and time zone now, read at each new connection. */
  readonly owner: () => OwnerInfo;
  /** The HTTP listener; without it the server serves IPC connections only. */
  readonly http?: HttpListenOptions;
  /** The console's built files, which the HTTP listener serves at `/` and `/mini`. */
  readonly consoleFiles?: ConsoleFiles;
  /** Whether the engine serves calls yet; `ready` when left out. */
  readonly state?: () => EngineState;
  /**
   * Whether the unlock mode has not given the engine the agent key yet, so it signs nothing;
   * never locked when left out.
   */
  readonly isLocked?: () => boolean;
  /** Whether the price watchers can price a token now, which a price order needs (decision 0194). */
  readonly canPrice: EngineOptions["canPrice"];
  /**
   * Whether the agent is offered a community plugin's tools now (decision 0350): every turn then
   * starts marked and auto mode asks. Required, so no composition can leave the mark out.
   */
  readonly communityPluginsOn: () => boolean;
  /**
   * Whether an agent has a listed MCP server on now (decision 0428): each of its turns then starts
   * marked and its auto mode asks. None when absent, as on self-hosted.
   */
  readonly listedMcpOn?: (agent: Id<"agt">) => boolean;
  /** Whether live auto orders fill; off when absent (decision 0195). */
  readonly liveOrderFills?: boolean;
  /** Whether a launch feed runs, whose records `market/scan` reads (decision 0256). */
  readonly launchFeed?: boolean;
  /** The quote assets, whose leader buys no copy order follows (decision 0260). */
  readonly quoteAssets?: EngineOptions["quoteAssets"];
  /** Reads what a token the registry does not list answers on chain, for its cards. */
  readonly readTokenFacts: EngineOptions["readTokenFacts"];
  /** Whether a launch's token holds code yet; without it no token launch is proposed. */
  readonly readTokenCode?: EngineOptions["launchTokenCode"];
  /** Each agent's workspace files. */
  readonly workspace: EngineOptions["workspace"];
  /** Handlers of operations the composition root answers, such as `engine/status`. */
  readonly handlers?: EngineHandlerTable;
  /**
   * The agent runtime's running turns, whose outside-content marks its proposals take; with none,
   * every proposal of a client with `agent` counts as outside content.
   */
  readonly turns?: RunningTurns;
  /** The owner's bot; without it the engine shows no card in Telegram. */
  readonly telegram?: TelegramParts;
  /**
   * Browser push (decision 0158): the VAPID key, the outbound HTTP the messages go through and
   * the endpoint check; without it the engine serves no browser push operation and sends no
   * browser a card.
   */
  readonly webPush?: WebPushParts;
  /**
   * The handlers only the owner's bot runs: the `config/change` that sets `owner.locale`, the one
   * setting the owner's chat changes (decision 0134). The protocol server never serves them.
   */
  readonly ownerChat?: Pick<EngineHandlerTable, "config/change">;
  readonly clock: Clock;
  readonly random: Random;
  /**
   * The secure generator of webhook rule secrets and the base of their URLs (decision 0338);
   * without them no rule is made.
   */
  readonly webhooks?: Pick<EngineOptions, "secretRandom" | "webhookBase">;
  readonly logger: Logger;
}

/** The engine with the protocol server that serves its operations and pushes. */
export interface ComposedEngine {
  readonly engine: Engine;
  readonly server: ProtocolServer;
  /**
   * Where the engine's pushes go: the server, and the owner's bot when there is one. Every notice
   * is stored on its way (decision 0133).
   */
  readonly publish: (push: EnginePush) => void;
  /** The one write path of the notices; `idle` resolves once every notice so far is stored. */
  readonly notices: NoticeLog;
  /** The owner's bot joined to the engine, when the options name one. */
  readonly telegram?: ComposedTelegram;
  /** The line of card pushes to the owner's browsers, when the options name browser push. */
  readonly webPush?: WebPushRelay;
}

// One quote or build that takes longer counts as a venue that is down (spec 6, section 3).
const venueCallTimeoutMs = 5_000;
// A risk source that takes longer counts as down, as a venue does: GoPlus and honeypot.is each
// answered within half a second when measured.
const riskSourceTimeoutMs = 5_000;

// The owner's bot, when the options name one, answers its presses and fast commands through the
// engine.
function joinTelegram(
  parts: EngineParts,
  options: ComposeEngineOptions,
  engine: {
    readonly answer: Engine["answer"];
    readonly drafts: Engine["launchDrafts"];
    readonly venues: VenueHost;
    readonly handlers: EngineHandlerTable;
    readonly notices: NoticeLog;
    readonly server: () => ProtocolServer;
  },
): ComposedTelegram | undefined {
  const { telegram, owner, chains, clock, random, logger } = options;
  if (telegram === undefined) {
    return undefined;
  }
  // The intake and the replies share one pace of the typing indicator (decision 0467).
  const bot = { typingPace: createTypingPace(clock), ...telegram };
  return composeTelegram(bot, {
    stores: parts.stores,
    answer: engine.answer,
    drafts: engine.drafts,
    handlers: { ...engine.handlers, ...options.ownerChat },
    chains,
    ...(options.destinations === undefined ? {} : { destinations: options.destinations }),
    venues: engine.venues,
    owner,
    stored: async () => engine.notices.idle(),
    // The replaced owner's Mini App connections end at once, as a revoked device's do.
    ownerReplaced: (userId) =>
      engine.server().endSessions(telegramCredentialOf(userId), "auth.revoked"),
    clock,
    random,
    logger: logger.child("telegram"),
    ...(options.isLocked === undefined ? {} : { isLocked: options.isLocked }),
  });
}

/** The venue host, its launch side and the risk check the engine trades through. */
interface Trading {
  readonly host: VenueHost;
  readonly launchHost: LaunchHost;
  readonly risk: RiskCheck;
}

// The venue host over the options' venues, its launch side (decision 0234), and the risk check
// that asks the profile's sources and builds its round trips there.
function tradingOf(parts: EngineParts, options: ComposeEngineOptions): Trading {
  const { clock, random, chains } = options;
  const hosted = { venues: options.venues, chains, clock, callTimeoutMs: venueCallTimeoutMs };
  const host = createVenueHost(hosted);
  const risk = createRiskCheck({
    ...options.risk,
    sources: parts.riskSources,
    sourceTimeoutMs: riskSourceTimeoutMs,
    host,
    chains,
    clock,
    random,
  });
  const launchHost = createLaunchHost({
    ...hosted,
    unboundFirstBuys: options.unboundFirstBuys ?? new Map(),
    signIns: options.signIns ?? new Map(),
  });
  return { host, launchHost, risk };
}

// The custody ports the engine takes: signing, ceilings, new wallets and, where custody gives
// them, the sealed export and the signer removal.
function custodyPartsOf(parts: EngineParts) {
  const { custody, ceilings, walletMaker, exporter, revoker } = parts;
  return {
    custody,
    ceilings,
    walletMaker,
    ...(exporter === undefined ? {} : { exporter }),
    ...(revoker === undefined ? {} : { revoker }),
  };
}

// The engine's switches: whether it is locked, whether a community plugin (decision 0350) or a
// listed MCP server (decision 0428) is on, whether live auto orders fill and whether a launch
// feed runs; and the log a turn that ended failed is written to.
function switchesOf(options: ComposeEngineOptions) {
  return {
    logger: options.logger,
    isLocked: options.isLocked ?? (() => false),
    communityPluginsOn: options.communityPluginsOn,
    ...(options.listedMcpOn === undefined ? {} : { listedMcpOn: options.listedMcpOn }),
    ...(options.liveOrderFills === true ? { liveOrderFills: true } : {}),
    ...(options.launchFeed === true ? { launchFeed: true } : {}),
  };
}

// The owner's time zone and language as they are now, read on each use.
function ownerReadsOf(
  options: ComposeEngineOptions,
): Pick<EngineOptions, "ownerTimeZone" | "ownerLocale"> {
  return {
    ownerTimeZone: () => options.owner().timezone,
    ownerLocale: () => options.owner().locale,
  };
}

// The engine on the profile parts, its venue host and risk check, publishing through `publish`.
function engineOf(
  parts: EngineParts,
  options: ComposeEngineOptions,
  given: {
    readonly ids: IdSource;
    readonly publish: (push: EnginePush) => void;
    readonly turns: RunningTurns;
    readonly trading: Trading;
    readonly uploads: UploadShelf;
  },
): Engine {
  const { host, launchHost, risk } = given.trading;
  return createEngine({
    stores: parts.stores,
    quotas: parts.quotas,
    breaker: parts.breaker,
    positions: options.positions,
    ...custodyPartsOf(parts),
    prices: parts.prices,
    marketReads: parts.marketReads,
    wallets: options.wallets,
    host,
    launchHost,
    risk,
    simulator: options.simulator,
    chainSimulator: options.risk.simulator,
    executor: options.executor,
    ...(options.heldWallets === undefined ? {} : { heldWallets: options.heldWallets }),
    paperBalances: options.paperBalances,
    ...switchesOf(options),
    canPrice: options.canPrice,
    ...chainPartsOf(options),
    ...(options.quoteAssets === undefined ? {} : { quoteAssets: options.quoteAssets }),
    readTokenFacts: options.readTokenFacts,
    ...(options.readTokenCode === undefined ? {} : { launchTokenCode: options.readTokenCode }),
    workspace: options.workspace,
    chains: options.chains,
    clock: options.clock,
    ids: given.ids,
    random: options.random,
    ...options.webhooks,
    ...agentPartsOf(options),
    publish: given.publish,
    turns: given.turns,
    ...ownerReadsOf(options),
    uploads: given.uploads,
    // A launch reads its picture from the shelf the server fills (decision 0234).
    launchImages: given.uploads,
    ...(options.telegram?.images === undefined ? {} : { botImages: options.telegram.images }),
  });
}

// The one write path of the notices: a delivery for the owner's bot when there is one, none for a
// kind the owner muted (decision 0185).
function noticeLogOf(parts: EngineParts, options: ComposeEngineOptions, ids: IdSource): NoticeLog {
  const { agents, notices } = parts.stores;
  return createNoticeLog({
    store: notices,
    surfaces: options.telegram === undefined ? [] : ["telegram"],
    isMuted: async (notice, call) => isNoticeMutedFor(agents, notice, call),
    ids,
    clock: options.clock,
    logger: options.logger,
  });
}

/**
 * Wires the engine and its protocol server on the profile parts both profiles fill: the server
 * signs callers in through the access store, keeps each write's result under its idempotency key
 * and routes calls to the engine's handlers; the engine's pushes reach the server, which numbers
 * them per topic. Every notice is stored first, with a delivery queued for the owner's bot when
 * there is one. A push that fails is logged and never stops the money path. With the owner's bot,
 * card pushes also reach Telegram, and notices go there from the outbox once the bot starts; with
 * browser push, they also reach the owner's browsers.
 */
export function composeEngine(parts: EngineParts, options: ComposeEngineOptions): ComposedEngine {
  const { clock, random, logger } = options;
  const ids = createIdSource({ clock, random });
  const webPush = composeWebPush(parts.stores.access, options);
  const notices = noticeLogOf(parts, options, ids);
  const publish = (push: EnginePush): void => {
    const stamped = notices.take(push);
    const toServer = () => server.publish(stamped);
    const toBot = () => telegram?.relay(stamped);
    sendToEach([toServer, toBot, () => webPush.relay?.relay(stamped)], logger);
  };
  // One record of running turns: the relay starts and ends them, and proposals take their marks.
  const turns = options.turns ?? createRunningTurns({ clock, logger });
  turns.onLapse(({ turn, cause }) => {
    logger.warn("chat.turn_lapsed", { agentId: turn.agent, traceId: turn.turn, reason: cause });
  });
  const trading = tradingOf(parts, options);
  // One shelf of uploads: the server fills it, and the engine reads the owner's images from it.
  const uploads = createUploadShelf({ clock, random });
  const engine = engineOf(parts, options, { ids, publish, turns, trading, uploads });
  const origin = consoleOriginCell();
  const table: EngineHandlerTable = {
    ...engine.handlers,
    ...accessHandlersOf({ ...options, stores: parts.stores, ids, origin, server: () => server }),
    ...webPush.handlers,
    ...options.handlers,
  };
  const handlers = markRuntimeTurns(table, turns);
  const telegram = joinTelegram(parts, options, {
    answer: engine.answer,
    drafts: engine.launchDrafts,
    venues: trading.host,
    handlers,
    notices,
    server: () => server,
  });
  const server = origin.watch(composeServer(parts, options, { handlers, publish, ids, uploads }));
  return {
    engine,
    server,
    publish,
    notices,
    ...(telegram === undefined ? {} : { telegram }),
    ...(webPush.relay === undefined ? {} : { webPush: webPush.relay }),
  };
}
