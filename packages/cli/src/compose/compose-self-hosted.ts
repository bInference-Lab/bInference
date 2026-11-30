import type { ChainRegistry, Signer } from "@binference/chain";
import { BinferenceError } from "@binference/core";
import { type Engine, type EnginePush, signerStoppedNotice } from "@binference/engine";
import type { AgentInboxMessage } from "@binference/engine/chat";
import { type RunningExecutor, signerRefusedNotice } from "@binference/engine/executor";
import type { EngineHandlerTable } from "@binference/engine/surfaces";
import type { EngineState } from "@binference/protocol";
import type { ProtocolServer } from "@binference/server";
import type { SignerRefusalNotice } from "@binference/signer";
import { isPublicEndpoint } from "../runtime/public-address.js";
import { selfHostedCeilingVenues } from "./ceiling-venues.js";
import { rpcHealthOf } from "./chain-reads.js";
import { type ComposedCustody, composeCustody } from "./compose-custody.js";
import { composeEngine } from "./compose-engine.js";
import { composeExecutor } from "./compose-executor.js";
import { type ComposedLock, composeLock } from "./compose-lock.js";
import { composeRuntimeWithPlugins, type RuntimeWithPlugins } from "./compose-plugins.js";
import type { ComposedPriceWatchers } from "./compose-price-watchers.js";
import type { ComposedRuntime } from "./compose-runtime.js";
import type { ComposedTelegram } from "./compose-telegram.js";
import { composeTrading, type TradingParts } from "./compose-trading.js";
import { type ComposedWatching, composeWatching, serveWatching } from "./compose-watching.js";
import { chatConfigPartsOf } from "./config-proposals.js";
import { engineHandlers } from "./engine-handlers.js";
import { createEngineStopper, type EngineStopper } from "./engine-restart.js";
import { chainIdentityRegistries } from "./identity-registries.js";
import { ownerReviewedPlugins } from "./listed-plugins.js";
import { selfHostedMarketReads } from "./market-reads.js";
import { chainNameResolvers } from "./name-resolvers.js";
import { botParts } from "./open-bot.js";
import {
  type Opened,
  type Opening,
  registryParts,
  selfHostedRatePrices,
} from "./open-engine-parts.js";
import { pricingOf } from "./order-pricing.js";
import { ownPartsOf } from "./own-parts.js";
import { publishedParts } from "./published-parts.js";
import { webhookPartsOf } from "./remote-reading.js";
import { selfHostedRiskSources } from "./risk-sources.js";
import { type SealKeyKeeper, sealKeyOf } from "./seal-key-keeper.js";
import { chainReadParts } from "./self-hosted-chain-reads.js";
import { chainStakingVenues } from "./staking-venues.js";
import { stateWorkspace } from "./state-workspace.js";
import { type TimedWork, timedWorkOf } from "./timed-work.js";

/**
 * The self-hosted engine, built and not yet listening, with the engine's timed work: the work that
 * waits for its time, such as a rescue address's ceiling change, the gas check, the auto orders
 * that wait for no price, the cards whose time is up, the schedules whose time came, the copy
 * orders' leader trades, the token launches waiting for their launchpad's pin (decision 0234), and
 * the daily summaries (decision 0273).
 */
export interface ComposedSelfHosted extends TimedWork {
  readonly server: ProtocolServer;
  /** Where the engine's pushes go: the server, and the owner's bot when there is one. */
  readonly publish: (push: EnginePush) => void;
  readonly executor: RunningExecutor;
  /** Records the positions a crash kept from recent paper fills. */
  readonly repairPaperFills: Engine["repairPaperFills"];
  /** Ends the paper fills a stop left unfinished and tells the notices it kept back. */
  readonly repairOrderFills: Engine["repairOrderFills"];
  /** Cancels every proposal a stop left before its card (decision 0444). */
  readonly endUnfinishedProposals: Engine["endUnfinishedProposals"];
  /** Tells each agent of a command it left running that the stop lost (decision 0409). */
  readonly tellLostShellJobs: Engine["tellLostShellJobs"];
  /** Takes the confirmed intents the lock held; logs a failure and never rejects. */
  readonly resume: (signal: AbortSignal) => Promise<void>;
  /** The call that `engine/stop` makes once the shutdown sequence exists. */
  readonly stopper: EngineStopper;
  /** `starting` until the startup order ends, then `ready`. */
  readonly state: { current: EngineState };
  readonly locked: ComposedLock;
  /** The owner's bot joined to the engine, when its token was read. */
  readonly telegram?: ComposedTelegram;
  /** The agent runtime, which starts once the engine serves. */
  readonly runtime: ComposedRuntime;
  /** The price and leader watchers, whose timers start once the engine serves. */
  readonly priceWatchers: ComposedPriceWatchers;
  readonly leaderWatchers: ComposedWatching["leaderWatchers"];
  readonly launchFeeds: ComposedWatching["launchFeeds"];
}

// The executor sends through the chains' relays; its pushes and settle messages reach the
// engine's once it exists.
function composeSending(
  opening: Opening,
  opened: Opened,
  context: {
    readonly parts: TradingParts;
    readonly custody: Signer;
    readonly chains: ChainRegistry;
  },
) {
  const { host, closers } = opening;
  const { log, stores } = opened;
  const { parts, chains } = context;
  const pushes = {
    publish: (_push: EnginePush): void => undefined,
    settled: (_message: AgentInboxMessage): void => undefined,
  };
  const composed = composeExecutor({
    stores,
    tracers: opened.tracers,
    positions: parts.positions,
    custody: context.custody,
    wallets: parts.wallets,
    prices: parts.prices,
    chains,
    venues: opened.venues,
    reads: parts.reads,
    relays: () => opened.settings.current().chains.relays,
    http: host.http,
    clock: host.clock,
    random: host.random,
    publish: (push) => pushes.publish(push),
    settled: (message) => pushes.settled(message),
    logger: log.logger,
    nameResolvers: chainNameResolvers(parts.reads),
    bridging: parts.bridging.executor,
    stakingVenues: chainStakingVenues(parts.reads, selfHostedRatePrices()),
    identityRegistries: chainIdentityRegistries(parts.reads),
    ...(host.testOrders === undefined ? {} : { liveOrderFills: true }),
  });
  // The executor finishes a signature or a send under way within the shutdown's budget.
  closers.add("executor", async (signal) => composed.executor.close({ signal }));
  return { ...composed, pushes };
}

// The confirmed intents an earlier run left wait for the keys (decision 0103); once the engine
// holds them, the executor takes them, after the intents recovery put in their queues.
function resumeOf(opened: Opened, executor: RunningExecutor) {
  return async (signal: AbortSignal): Promise<void> => {
    try {
      await executor.takeConfirmed({ signal });
    } catch (error) {
      const errorCode = error instanceof BinferenceError ? error.code : "unexpected";
      opened.log.logger.error("engine.resume_failed", { errorCode });
    }
  };
}

/** The parts the server is built over, before it exists, the watchers among them. */
interface Wiring extends ComposedWatching, RuntimeWithPlugins {
  readonly state: { current: EngineState };
  readonly parts: TradingParts;
  readonly chains: ChainRegistry;
  readonly custody: ComposedCustody;
  readonly sending: ReturnType<typeof composeSending>;
  readonly resume: (signal: AbortSignal) => Promise<void>;
  readonly locked: ComposedLock;
  readonly stopper: EngineStopper;
  /** What a signer that stops by itself sets off, once the server can say so. */
  readonly signerStopped: { run: () => void };
  /** What a step the signer refused sets off, once the server can say so. */
  readonly signerRefused: { run: (notice: SignerRefusalNotice) => void };
  /**
   * Where a long job's end goes, once the server can say so, and the engine's handlers, which a
   * check run reads the engine through (decision 0445), once it is composed.
   */
  readonly jobs: { publish: (push: EnginePush) => void; engine?: EngineHandlerTable };
  /** Whether backups are sealed to the sealing key yet, and the owner key hook that moves them. */
  readonly sealKey: SealKeyKeeper;
}

function composeParts(opening: Opening, opened: Opened): Wiring {
  const { host, platform } = opening;
  const state: { current: EngineState } = { current: "starting" };
  const parts = composeTrading(opening, opened);
  const { chains } = opened;
  const signerStopped = { run: (): void => undefined };
  const signerRefused = { run: (_notice: SignerRefusalNotice): void => undefined };
  const sealKey = sealKeyOf(opened);
  const custody = composeCustody(opening, opened, {
    chains,
    venues: selfHostedCeilingVenues({
      venues: [...opened.venues, ...chainIdentityRegistries(parts.reads)],
      reads: parts.reads,
      bridges: parts.bridging.executor.bridges,
    }),
    onStopped: () => signerStopped.run(),
    onRefusal: (notice) => signerRefused.run(notice),
    sealKey,
  });
  const sending = composeSending(opening, opened, { parts, custody: custody.cell.signer, chains });
  const resume = resumeOf(opened, sending.executor);
  const locked = composeLock({
    host,
    platform,
    config: opened.config,
    install: opened.install,
    started: state,
    openCustody: custody.open,
    resume,
  });
  const stopper = createEngineStopper(platform, host.clock);
  const jobs: Wiring["jobs"] = { publish: (_push: EnginePush): void => undefined };
  return {
    ...composeWatching(opening, opened, parts.reads),
    jobs,
    state,
    parts,
    chains,
    custody,
    sending,
    resume,
    locked,
    stopper,
    signerStopped,
    signerRefused,
    sealKey,
    ...composeRuntimeWithPlugins(opening, opened, { jobs, profile: ownerReviewedPlugins }),
  };
}

// The operations the composition root answers: the engine's own, and those routed to the runtime.
function ownHandlersOf(opening: Opening, opened: Opened, wiring: Wiring): EngineHandlerTable {
  const { parts, custody, sending, locked, runtime } = wiring;
  return {
    ...runtime.handlers,
    ...wiring.plugins.handlers,
    ...engineHandlers(opening, opened, {
      rpc: () => rpcHealthOf(parts.reads, opening.host.clock),
      executor: sending.health,
      custody: () => (custody.cell.isOpen() ? "ok" : "fail"),
      backupKey: () => (wiring.sealKey.isSealed() ? "ok" : "warn"),
      stopper: wiring.stopper,
      restart: wiring.stopper.restart,
      locked,
      jobs: wiring.jobs,
      runtime: runtime.health,
      pick: async (agent, picks) => runtime.pick(agent, picks),
      models: () => runtime.models(),
      watcher: wiring.priceWatchers.health,
      communityPluginsOn: wiring.agentSide.communityPluginsOn,
    }),
  };
}

// Browser push, when the engine holds a VAPID key.
function webPushOf(opening: Opening, opened: Opened) {
  const key = opened.webPushKey;
  return key === undefined ? {} : { webPush: { key, http: opening.host.http, isPublicEndpoint } };
}

// The engine and its protocol server over the wired parts.
function composeServing(opening: Opening, opened: Opened, wiring: Wiring) {
  const { host } = opening;
  const { log, stores } = opened;
  const { parts, custody, sending, locked } = wiring;
  // `telegram.topicsPerAgent` is read for each notice and `telegram.replies` for each turn, so a
  // change in config.json5 applies to the next.
  const telegram = () => opened.settings.current().telegram;
  const bot = opened.bot === undefined ? undefined : botParts(opened.bot, stores, telegram);
  return composeEngine(
    {
      ...ownPartsOf(custody, host, stores),
      prices: parts.prices,
      riskSources: selfHostedRiskSources(host.http),
      marketReads: selfHostedMarketReads(wiring.sources, host.clock),
    },
    {
      ...registryParts(wiring.chains),
      venues: opened.venues,
      simulator: parts.simulators.simulator,
      risk: {
        cache: stores.riskCache,
        cacheTtlMs: () => opened.settings.current().risk.cacheTtlSec * 1_000,
        simulator: parts.simulators.txSimulator,
      },
      wallets: parts.wallets,
      version: host.version,
      owner: () => opened.settings.current().owner,
      ...publishedParts(opened.settings, bot),
      ...(opened.consoleFiles === undefined ? {} : { consoleFiles: opened.consoleFiles }),
      state: locked.state,
      isLocked: () => locked.lock.isLocked(),
      ...pricingOf(host, wiring.priceWatchers.canPrice),
      ...chainReadParts(parts.reads, host.version),
      bridging: parts.bridging.engine,
      workspace: stateWorkspace(opening.platform),
      ...chatConfigPartsOf(opening, opened, wiring.stopper.restart),
      ...webPushOf(opening, opened),
      ...wiring.agentSide,
      handlers: ownHandlersOf(opening, opened, wiring),
      clock: host.clock,
      random: host.random,
      webhooks: webhookPartsOf(opening, opened),
      logger: log.logger,
      executor: sending.executor,
      heldWallets: () => sending.executor.heldWallets(),
      positions: parts.positions,
      paperBalances: parts.paperBalances,
      ...wiring.watchedParts,
    },
  );
}

/**
 * Builds the self-hosted engine on its opened config, log and stores: custody, empty until the
 * lock opens it; one RPC failover per chain, which the prices, the wallet facts, the simulators and
 * the executor's reads share; the executor over it and the chains' relays; the lock over the
 * install's keys; the engine over the venues, those parts and the stored positions; and its
 * protocol server, which answers `engine.starting` until the startup order ends. A signer that stops by itself locks the engine again, and every
 * surface hears it. Each part adds its closer, so the shutdown sequence closes the server first,
 * then lets the executor finish what it signs and sends, then stops the signer.
 */
export function composeSelfHosted(opening: Opening, opened: Opened): ComposedSelfHosted {
  const wiring = composeParts(opening, opened);
  const { sending, locked, state, stopper, resume } = wiring;
  const { engine, server, publish, telegram, webPush } = composeServing(opening, opened, wiring);
  if (telegram !== undefined) {
    // The bot's line to the chat closes after the server, so nothing new reaches it, and before
    // the store; notices published later wait in the outbox for the next start.
    opening.closers.add("telegram", async () => telegram.close());
  }
  if (webPush !== undefined) {
    // As the bot's line: after the server, before the store it drops gone subscriptions from.
    opening.closers.add("web_push", async () => webPush.close());
  }
  // The launches a draft's Start began stop before the bot's line, so their ends still reach it.
  opening.closers.add("launch_drafts", async () => engine.launchDrafts.close());
  opening.closers.add("launch_uploads", async () => engine.launchUploads.close());
  sending.pushes.publish = publish;
  sending.pushes.settled = engine.pushSettled;
  locked.announce.publish = publish;
  wiring.jobs.publish = publish;
  wiring.jobs.engine = engine.handlers;
  wiring.watcherPushes.publish = publish;
  const watching = serveWatching(wiring, engine);
  wiring.signerRefused.run = ({ intent, refused }) => {
    publish(signerRefusedNotice({ intent, refused }));
  };
  wiring.signerStopped.run = () => {
    locked.lock.lock();
    opened.log.logger.error("engine.signer_stopped");
    publish({ topic: "engine", kind: "engine/state", data: { state: locked.state() } });
    publish(signerStoppedNotice());
  };
  return {
    server,
    publish,
    executor: sending.executor,
    ...timedWorkOf(engine),
    repairPaperFills: engine.repairPaperFills,
    repairOrderFills: engine.repairOrderFills,
    endUnfinishedProposals: engine.endUnfinishedProposals,
    tellLostShellJobs: engine.tellLostShellJobs,
    resume,
    stopper,
    state,
    locked,
    runtime: wiring.runtime,
    ...watching,
    ...(telegram === undefined ? {} : { telegram }),
  };
}
