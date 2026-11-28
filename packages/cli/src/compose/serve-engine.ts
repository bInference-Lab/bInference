import { BinferenceError, type Logger, type Result } from "@binference/core";
import { lockedNotice, type PublishPush } from "@binference/engine";
import { privyUnreachableNotice } from "@binference/engine/install";
import { restartedNotice } from "@binference/engine/notices";
import { createShutdown, type ShutdownReport, watchFile } from "@binference/platform";
import type { LockReason } from "../unlock/unlock-keys.js";
import { type BotChannel, startBotChannel } from "./bot-channel.js";
import { breakerFollower, followBreakerAtStart, startBreakerTimer } from "./breaker-timer.js";
import { startBridgeTimer } from "./bridge-timer.js";
import { startCardTimer } from "./card-timer.js";
import { startClaimReadyTimer } from "./claim-ready-timer.js";
import { backupPartsOf, startNightlyBackups } from "./compose-backups.js";
import { type ComposedSelfHosted, composeSelfHosted } from "./compose-self-hosted.js";
import { startUpdateChecks, tellUpdateOutcome } from "./compose-updates.js";
import { startConfigReload } from "./config-reload.js";
import { startCopyTimer } from "./copy-timer.js";
import { startDowntimeTimer } from "./downtime-timer.js";
import { takeRestartRecord } from "./engine-restart.js";
import { startGasCheckTimer } from "./gas-check-timer.js";
import { listenForProtocol, type Opened, type Opening } from "./open-engine-parts.js";
import { startTestOrders } from "./order-pricing.js";
import { startOrderTimer } from "./order-timer.js";
import { startPaperStartTimer } from "./paper-start-timer.js";
import { startPinTimer } from "./pin-timer.js";
import { startPruneTimer } from "./prune-timer.js";
import { startScheduleTimer } from "./schedule-timer.js";
import { startSettleTimer } from "./settle-timer.js";
import type { RunningEngine, StartOutcome } from "./start-outcome.js";
import { startSummaryTimer } from "./summary-timer.js";
import { startUnlockRetry } from "./unlock-retry.js";
import { startWebhookFillTimer } from "./webhook-fill-timer.js";
import { listenForWebhooks } from "./webhook-listening.js";

// Hands every part's closer to the one shutdown sequence, which stop signals and `engine/stop`
// start, last opened first: the agent runtime, the settle timer, the server, so nothing new comes
// in, the executor, which finishes what it signs and sends, the signer, the stores, the log and
// the lock.
function startShutdown(
  opening: Opening,
  opened: Opened,
): { readonly stop: () => void; readonly finished: Promise<ShutdownReport> } {
  const { host, platform, closers } = opening;
  const shutdown = createShutdown({
    clock: host.clock,
    budgetMs: opened.config.engine.shutdownBudgetMs,
    events: host.signals,
    signals: platform.stopSignals,
  });
  shutdown.add("announce", async () => opened.log.logger.info("engine.stopping"));
  closers.handTo(shutdown);
  const finished = shutdown.finished.then((report) => {
    shutdown.dispose();
    return report;
  });
  return { stop: () => void shutdown.stop("request"), finished };
}

// The timers that read and tell, locked or not: the launches' pins, the daily summaries, the
// bridges in transit and the unstaked coin ready to claim; the paper start of each agent that
// never had a paper portfolio (decision 0450); and the daily prune of old records and idempotency
// keys.
function startReadTimers(
  composed: ComposedSelfHosted,
  timers: Pick<Parameters<typeof startPinTimer>[0], "clock" | "closers" | "logger">,
): void {
  startPinTimer({ checkPins: composed.checkPins, ...timers });
  startSummaryTimer({ sendDailySummaries: composed.sendDailySummaries, ...timers });
  startBridgeTimer({ followBridges: composed.followBridges, ...timers });
  startClaimReadyTimer({ tellClaimsReady: composed.tellClaimsReady, ...timers });
  startPaperStartTimer({ startPaper: composed.startPaper, ...timers });
  const { server, pruneRecords } = composed;
  startPruneTimer({ pruneRecords, pruneKeys: async (call) => server.pruneKeys(call), ...timers });
}

// Starts the downtime re-check's timer and answers its pause check, which the price triggers read.
async function startDowntime(opening: Opening, composed: ComposedSelfHosted, logger: Logger) {
  const pauses = await startDowntimeTimer({
    downtime: composed.downtime,
    onPause: () => composed.priceWatchers.afterPause(),
    clock: opening.host.clock,
    closers: opening.closers,
    logger,
  });
  return pauses.check;
}

// The breaker's follower, which looks at the breaker once before anything else goes on and then
// keeps what it last logged for the timer (decision 0439).
async function followBreakerFirst(
  composed: ComposedSelfHosted,
  logger: Logger,
  signal: AbortSignal,
): Promise<(call: { readonly signal: AbortSignal }) => Promise<void>> {
  const follow = breakerFollower({ followBreaker: composed.followBreaker, logger });
  await followBreakerAtStart(follow, { signal, logger });
  return follow;
}

// What a stop left: the proposals before their cards (decision 0444), the positions of paper
// fills, the rows of order fills, the launches' pins and the agent's commands it lost.
async function repairAfterStop(composed: ComposedSelfHosted, signal: AbortSignal): Promise<void> {
  await composed.endUnfinishedProposals({ signal });
  await composed.repairPaperFills({ signal });
  await composed.repairOrderFills({ signal });
  await composed.checkPins({ signal, isRepair: true });
  await composed.tellLostShellJobs({ signal });
}

// What the owner hears once the engine serves: that it is locked, but while `binference update`
// holds it locked to judge it (decision 0356), and how the last update ended.
async function tellServing(
  opening: Opening,
  opened: Opened,
  started: { readonly publish: PublishPush; readonly unlocked: Result<void, LockReason> },
): Promise<void> {
  const { publish, unlocked } = started;
  if (!unlocked.ok) {
    opened.log.logger.warn("engine.locked", { errorCode: `unlock.${unlocked.error}` });
  }
  if (!unlocked.ok && unlocked.error !== "update_checking") {
    publish(lockedNotice());
  }
  await tellUpdateOutcome(opening, opened, publish);
  await tellRestart(opening, opened, publish);
}

// Tells the owner what the restart that started this engine applied (decision 0395); a record
// that cannot be read or removed is logged, and nothing is told.
async function tellRestart(opening: Opening, opened: Opened, publish: PublishPush): Promise<void> {
  try {
    const record = await takeRestartRecord(opening.platform.stateFolder.root, opening.signal);
    if (record !== undefined) {
      publish(restartedNotice(record.reason === "config" ? record.changed : []));
    }
  } catch (error) {
    const errorCode = error instanceof BinferenceError ? error.code : "unexpected";
    opened.log.logger.warn("engine.restart_unread", { errorCode });
  }
}

function isUnreachable(unlocked: Result<void, LockReason>): boolean {
  return !unlocked.ok && unlocked.error === "custody_unreachable";
}

// The reload of `config.json5` (decision 0118), whose changed keys reach the venues' keys, the
// owner's proxy, then the agent runtime, which carries the proxy in its settings.
function startReload(opening: Opening, opened: Opened, composed: ComposedSelfHosted): void {
  const { configReload } = opened;
  configReload.applyNow = startConfigReload({
    file: opening.platform.stateFolder.configFile,
    readConfig: opened.readConfig,
    settings: opened.settings,
    journal: { journal: opened.stores.configJournal, publish: composed.publish },
    follow: async (keys, reading) => {
      await opened.followVenues(keys, reading);
      const proxy = await opened.proxy.follow(keys, reading);
      await composed.runtime.followReload(keys, reading);
      return proxy === undefined ? {} : { proxy };
    },
    watch: watchFile,
    clock: opening.host.clock,
    closers: opening.closers,
    logger: opened.log.logger,
  }).applyNow;
}

// What runs while the engine serves: the settle timer, the gas check, the order and card timers,
// the schedule queue, the copy orders, the daily summaries, the bridges in transit, the price
// watchers, the nightly backup, the daily update check, the reload of `config.json5` when it changes (decision 0118), and
// the retries of the signer step after a start that found Privy out of reach (decision 0119).
function startTimers(
  opening: Opening,
  opened: Opened,
  started: {
    readonly composed: ComposedSelfHosted;
    readonly unlocked: Result<void, LockReason>;
    readonly followBreaker: (call: { readonly signal: AbortSignal }) => Promise<void>;
  },
): void {
  const { host, closers } = opening;
  const { logger } = opened.log;
  const { composed } = started;
  startBreakerTimer({ follow: started.followBreaker, clock: host.clock, closers, logger });
  const { lock } = composed.locked;
  const timers = { isLocked: () => lock.isLocked(), clock: host.clock, closers, logger };
  startSettleTimer({ settle: composed.settle, ...timers });
  startGasCheckTimer({ checkGas: composed.checkGas, ...timers });
  startOrderTimer({ tickOrders: composed.tickOrders, clock: host.clock, closers, logger });
  startCardTimer({ expireCards: composed.expireCards, clock: host.clock, closers, logger });
  startScheduleTimer({ runSchedules: composed.runSchedules, ...timers });
  startCopyTimer({ runCopies: composed.runCopies, clock: host.clock, closers, logger });
  const { fillWebhookAlerts } = composed;
  startWebhookFillTimer({ fillWebhookAlerts, clock: host.clock, closers, logger });
  startReadTimers(composed, { clock: host.clock, closers, logger });
  composed.priceWatchers.start(closers, logger.child("watcher"));
  composed.leaderWatchers.start(closers, logger.child("watcher"));
  composed.launchFeeds.start(closers, logger.child("watcher"));
  startTestOrders(opening, composed.priceWatchers.triggers);
  const backups = backupPartsOf(opening, opened.stores.backups, logger);
  startNightlyBackups(opening, {
    parts: backups,
    settings: opened.settings,
    publish: composed.publish,
  });
  startUpdateChecks(opening, opened, composed.publish);
  startReload(opening, opened, composed);
  if (isUnreachable(started.unlocked)) {
    const { clock, random } = host;
    const onGiveUp = (): void => composed.publish(privyUnreachableNotice());
    startUnlockRetry({ lock, clock, random, closers, logger, onGiveUp });
  }
}

// The owner's bot, when its token was read, as the channels step of the startup order. An engine
// whose agent key was removed leaves the bot to the machine that took its place (decision 0140):
// Telegram ends the polling of one of two machines that poll one bot.
function botChannelOf(
  opening: Opening,
  opened: Opened,
  started: { readonly composed: ComposedSelfHosted; readonly unlocked: Result<void, LockReason> },
): BotChannel | undefined {
  const { telegram } = started.composed;
  const { unlocked } = started;
  if (!unlocked.ok && unlocked.error === "signer_revoked") {
    opened.log.logger.warn("telegram.bot_skipped", { errorCode: "unlock.signer_revoked" });
    return undefined;
  }
  if (telegram === undefined || opened.bot === undefined) {
    return undefined;
  }
  const { host, closers } = opening;
  const logger = opened.log.logger.child("telegram");
  const { token, api } = opened.bot;
  return startBotChannel({ telegram, token, api, host, closers, logger });
}

/**
 * Serves the engine in the startup order of ARCHITECTURE.md section 24, once the lock, the config,
 * the stores, their migrations and the integrity check are done: the protocol server listens at
 * once, answering every call but `engine/status` with `engine.starting`, and the webhook listener
 * beside it, which stores each alert it accepts in the inbox; the keys open through the
 * unlock mode and start the signer and custody, or leave the engine locked with the reason
 * (decisions 0103 and 0117); every unfinished live intent is recovered by hash and nonce and holds
 * its place in its wallet's queue, every proposal a stop left before its card is cancelled
 * (decision 0444), and each recent paper fill a crash left without positions gets them; the
 * downtime re-check takes every auto order to check after the stop (decision 0266);
 * once unlocked, the confirmed intents an earlier run left go to
 * the executor; the timer for work that waits for its time starts, the watch on `config.json5`
 * that reloads the settings (decision 0118), and after a start that found Privy out of reach, the
 * signer step's retries (decision 0119); the owner's bot's channel, unless another machine took
 * over the wallets (decision 0140); the agent runtime, whose closer the shutdown runs first; then
 * the engine is `ready`, or `locked`, and says so on topic `engine`, and the bot starts polling.
 */
export async function serveEngine(opening: Opening, opened: Opened): Promise<StartOutcome> {
  const { platform, signal } = opening;
  const { config, log } = opened;
  const composed = composeSelfHosted(opening, opened);
  const { server, executor, state, locked, publish } = composed;
  const listening = await listenForProtocol(opening, server);
  if (!listening.ok) {
    return listening.error === "port_taken"
      ? { ok: false, refusal: "port_taken", port: config.engine.port }
      : { ok: false, refusal: "already_running", folder: platform.stateFolder.root };
  }
  const isLocked = () => locked.lock.isLocked();
  const webhooks = await listenForWebhooks(opening, opened, { publish, isLocked });
  // Before the keys, the recovery and the repairs: no intent a stop left goes on while the
  // breaker holds (decision 0439).
  const followBreaker = await followBreakerFirst(composed, log.logger, signal);
  const unlocked = await locked.lock.unlock({ signal });
  await executor.recover({ signal });
  // Before the repairs and the timers: the re-check counts the skips they record, and no price
  // reaches the triggers before it took the orders to check (decision 0267).
  composed.priceWatchers.triggers.pauses = await startDowntime(opening, composed, log.logger);
  await repairAfterStop(composed, signal);
  if (unlocked.ok) {
    await composed.resume(signal);
  }
  startTimers(opening, opened, { composed, unlocked, followBreaker });
  const channel = botChannelOf(opening, opened, { composed, unlocked });
  // Started last, so its closer runs first: the runtime stops before every other part.
  composed.runtime.begin(server);
  const { stop, finished } = startShutdown(opening, opened);
  composed.stopper.stop = stop;
  state.current = "ready";
  server.publish({ topic: "engine", kind: "engine/state", data: { state: locked.state() } });
  log.logger.info("engine.ready");
  channel?.begin();
  await tellServing(opening, opened, { publish, unlocked });
  const engine: RunningEngine = {
    ...listening.value,
    ...(webhooks === undefined ? {} : { webhooks }),
    logFile: log.file,
    state: locked.state(),
    ...(unlocked.ok ? {} : { lockReason: unlocked.error }),
    finished,
    isRestarting: () => composed.stopper.restart.isRequested(),
  };
  return { ok: true, engine };
}
