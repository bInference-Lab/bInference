import { BinferenceError, type Logger, type Secret } from "@binference/core";
import { createPollerLeases, pollWorker, runPolling } from "@binference/telegram";
import type { Api } from "grammy";
import type { CliHost } from "../program/cli-host.js";
import type { Closers } from "./closers.js";
import type { ComposedTelegram } from "./compose-telegram.js";

/** The owner's bot as a channel of the startup order. */
export interface BotChannel {
  /** Starts the channel; call it once the engine is ready. */
  begin(): void;
}

/** What the channel runs on. */
export interface BotChannelOptions {
  readonly telegram: ComposedTelegram;
  readonly token: Secret;
  /** The bot's `Api`, with its throttler, which clears a webhook after a conflict. */
  readonly api: Api;
  readonly host: Pick<CliHost, "http" | "clock" | "random" | "workerExecArgv">;
  /** Where the channel adds what stops it. */
  readonly closers: Closers;
  readonly logger: Logger;
}

function codeOf(error: ErrorOptions["cause"]): string {
  return error instanceof BinferenceError ? error.code : "unexpected";
}

// The menu and the bot's descriptions; a refusal is logged and the bot runs on without them.
async function register(options: BotChannelOptions, signal: AbortSignal): Promise<void> {
  try {
    await options.telegram.commands.register({ signal });
  } catch (error) {
    if (!signal.aborted) {
      options.logger.warn("telegram.menu_failed", { errorCode: codeOf(error) });
    }
  }
}

// The outbox, the updates an earlier run stored, then long polling until the stop, while the menu
// and the descriptions register beside them: a Bot API wait on one of those, such as a flood
// wait, never holds the owner's messages back.
async function runChannel(options: BotChannelOptions, signal: AbortSignal): Promise<void> {
  await Promise.all([register(options, signal), receive(options, signal)]);
}

async function receive(options: BotChannelOptions, signal: AbortSignal): Promise<void> {
  const { telegram, host, logger } = options;
  telegram.start();
  const execArgv = host.workerExecArgv === undefined ? {} : { execArgv: host.workerExecArgv };
  try {
    await telegram.ingress.resume({ signal });
    await runPolling(
      {
        worker: pollWorker,
        token: options.token,
        api: options.api,
        http: host.http,
        ...execArgv,
        leases: createPollerLeases(),
        intake: telegram.ingress,
        clock: host.clock,
        random: host.random,
        logger,
      },
      { signal },
    );
  } catch (error) {
    if (!signal.aborted) {
      logger.error("telegram.polling_stopped", { errorCode: codeOf(error) });
    }
  }
}

/**
 * Adds the bot's channel at the channels step of the startup order (ARCHITECTURE.md section 24):
 * its closer now, so the shutdown stops polling first, and `begin` once the engine is ready, since
 * the owner's calls from Telegram skip the server's check for an engine still starting. `begin`
 * starts sending the outbox's notices, handles the updates an earlier run stored but did not
 * handle, then long-polls from the poll worker into the ingress, while it registers the fast
 * commands' menu and the bot's descriptions beside them; a refused registration is logged as
 * `telegram.menu_failed`.
 * Polling that a fault no retry fixes ends, such as a refused token or another program polling
 * the bot for 2 minutes, is logged as `telegram.polling_stopped`; the engine runs on. A webhook
 * set on the bot is deleted once, and polling backs off and tries again meanwhile.
 */
export function startBotChannel(options: BotChannelOptions): BotChannel {
  const stop = new AbortController();
  const run = { polling: Promise.resolve() };
  options.closers.add("telegram polling", async () => {
    stop.abort();
    await run.polling;
  });
  return {
    begin: () => {
      run.polling = runChannel(options, stop.signal);
    },
  };
}
