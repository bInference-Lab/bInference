import { createConnection } from "node:net";
import { createProtocolClient, type ProtocolClient } from "@binference/client";
import { BinferenceError, createDeadline } from "@binference/core";
import { operations, type ProtocolErrorCode, protocolErrorCodes } from "@binference/protocol";
import { WebSocket } from "ws";
import { cliTokenFile, readCliToken } from "../compose/cli-token.js";
import { engineEndpoint, platformOf } from "../compose/engine-locations.js";
import { createFileLogger } from "../logging/file-logger.js";
import type { CliHost } from "../program/cli-host.js";
import type { CliOutput, ExitCode } from "../program/cli-output.js";

/** A CLI client signed in to the engine over IPC, or why there is none. */
export type EngineConnection =
  | { readonly ok: true; readonly client: ProtocolClient }
  | { readonly ok: false; readonly reason: "not_running"; readonly folder: string }
  | { readonly ok: false; readonly reason: "no_sign_in"; readonly file: string }
  | { readonly ok: false; readonly reason: "refused" | "failed"; readonly code: string };

const commandBudgetMs = 15_000;
// A one-shot command tries a lost connection once more, then gives up.
const oneShotReconnect = { attempts: 1, baseDelayMs: 200, maxDelayMs: 200, budgetMs: 2_000 };

/**
 * A WebSocket to the engine over its IPC socket; the host name only fills the request line. A
 * `ws` socket throws an `error` event nobody hears, such as a write to an engine that stopped a
 * moment ago. The client reads only `close`, which always follows, so both hear errors here.
 */
export function ipcWebSocket(address: string): WebSocket {
  const socket = new WebSocket("ws://localhost/ws", {
    createConnection: () => createConnection({ path: address }).on("error", () => undefined),
    perMessageDeflate: false,
  });
  socket.on("error", () => undefined);
  return socket;
}

type CallFailure = Extract<EngineConnection, { readonly reason: "refused" | "failed" }>;

function failureOf(error: ErrorOptions["cause"]): CallFailure {
  const code = error instanceof BinferenceError ? error.code : "unexpected";
  return { ok: false, reason: code.startsWith("auth.") ? "refused" : "failed", code };
}

/**
 * Connects the CLI, or terminal chat as `kind` `tui`, to the engine of the host's state folder over
 * its IPC endpoint and signs in with the token in `auth/cli.token`. Answers `not_running` when nothing listens there, and
 * `no_sign_in` when the token file is missing. The caller closes the client.
 */
export async function connectEngine(
  host: CliHost,
  signal: AbortSignal,
  kind: "cli" | "tui" = "cli",
): Promise<EngineConnection> {
  const platform = platformOf(host);
  const endpoint = engineEndpoint(platform);
  const probe = await endpoint.connect(signal);
  if (!probe.ok) {
    return { ok: false, reason: "not_running", folder: platform.stateFolder.root };
  }
  probe.value.destroy();
  const file = cliTokenFile(platform.stateFolder);
  const token = await readCliToken(file, signal);
  if (token === undefined) {
    return { ok: false, reason: "no_sign_in", file };
  }
  return signIn(host, { token, kind }, signal);
}

/**
 * Who signs in: a client token and the kind of client it is for. Terminal chat signs in with the
 * CLI's token as `tui` and keeps its connection, so it reconnects as long as the client's limits
 * allow; a one-shot command tries a lost connection once more.
 */
export interface SignInAs {
  readonly token: string;
  readonly kind: "cli" | "mcp" | "tui";
}

/**
 * Signs in to the engine of the host's state folder over its IPC endpoint with a token: the CLI's,
 * or an MCP client's to check that it still signs in. A refusal is `refused`, any other failure
 * `failed`. The caller closes the client.
 */
export async function signIn(
  host: CliHost,
  as: SignInAs,
  signal: AbortSignal,
): Promise<EngineConnection> {
  const endpoint = engineEndpoint(platformOf(host));
  const client = createProtocolClient({
    operations,
    openSocket: () => ipcWebSocket(endpoint.address),
    client: { kind: as.kind, version: host.version },
    credential: { token: as.token },
    clock: host.clock,
    random: host.random,
    logger: createFileLogger({
      file: { append: () => undefined, close: async () => Promise.resolve() },
      level: () => "error",
      clock: host.clock,
      subsystem: "cli",
    }),
    ...(as.kind === "tui" ? {} : { limits: { reconnect: oneShotReconnect } }),
  });
  try {
    await client.connect(signal);
    return { ok: true, client };
  } catch (error) {
    client.close();
    return failureOf(error);
  }
}

/** Prints why the CLI could not reach the engine, and answers the exit code 1. */
export function reportUnreachable(
  output: CliOutput,
  failure: Exclude<EngineConnection, { readonly ok: true }>,
): ExitCode {
  switch (failure.reason) {
    case "not_running":
      output.fail({
        code: "engine.not_running",
        key: "check.connect.notRunning",
        values: { folder: failure.folder },
      });
      break;
    case "no_sign_in":
      output.fail({
        code: "cli.no_sign_in",
        key: "check.connect.noSignIn",
        values: { file: failure.file },
      });
      break;
    case "refused":
      output.fail({
        code: failure.code,
        key: "check.connect.refused",
        values: { code: failure.code },
      });
      break;
    case "failed":
      output.fail({
        code: failure.code,
        key: "check.connect.failed",
        values: { code: failure.code },
      });
      break;
  }
  return 1;
}

// Codes a call meets when its connection's sign-in ends; the CLI asks for a new start for these.
const signInCodes: ReadonlySet<string> = new Set([
  "auth.required",
  "auth.invalid",
  "auth.expired",
  "auth.revoked",
  "auth.origin",
]);
const callCodes: ReadonlySet<string> = new Set(
  protocolErrorCodes.filter((code) => !signInCodes.has(code)),
);
// The engine refused on a rule the owner can change, so the command exits 2 (ENGINEERING 24.5).
const policyCodes: ReadonlySet<ProtocolErrorCode> = new Set([
  "auth.scope",
  "auth.local_only",
  "agent.frozen",
  "agent.paper_only",
  "agent.disclaimer",
  "wallet.unfunded",
  "wallet.launch_exists",
  "wallet.no_launch_calls",
  "wallet.bridge_exists",
  "wallet.no_bridge_calls",
  "address.launch_wallet",
  "address.bridge_wallet",
  "address.venue_contract",
  "intent.own_wallet_recipient",
  "intent.bridge_wallet_missing",
  "intent.bridge_wallet_only",
  "intent.extra_wallet",
  "limit.daily_cap",
  "limit.needs_admin",
  "limit.over_ceiling",
  "limit.venue_in_use",
  "limit.needs_launch_wallet",
  "limit.needs_bridge_wallet",
  "limit.bridge_ceiling",
  "wallet.ceiling_too_large",
  "wallet.ceiling_bad_bridge",
  "wallet.ceiling_uncapped",
  "wallet.venue_not_run",
]);

function isCallCode(code: string): code is ProtocolErrorCode {
  return callCodes.has(code);
}

// The line that names what a refusal's details hold, for a refusal the owner fixes by name: the
// venues a ceiling change removes that the agent's limits still name.
const detailLines: Readonly<Partial<Record<ProtocolErrorCode, string>>> = {
  "limit.venue_in_use": "ceiling.venuesInUse",
};

/**
 * Prints why a call failed and answers the exit code: a protocol code the engine refused the call
 * with gets its message from the i18n `error` area, and a line naming what its details hold when
 * the owner fixes it by name, and exits 2 when a rule refused it; a lost connection or a sign-in
 * that ended prints why the CLI could not reach the engine.
 */
function reportCallFailure(output: CliOutput, error: ErrorOptions["cause"]): ExitCode {
  const code = error instanceof BinferenceError ? error.code : "unexpected";
  if (!isCallCode(code)) {
    return reportUnreachable(output, failureOf(error));
  }
  output.refuse(code);
  const line = detailLines[code];
  const venues = error instanceof BinferenceError ? error.details["venues"] : undefined;
  if (line !== undefined && typeof venues === "string") {
    output.explain(line, { venues });
  }
  return policyCodes.has(code) ? 2 : 1;
}

/** One session of a command with the engine: its calls, within a budget by the host's clock. */
export interface EngineSession {
  readonly budgetMs: number;
  readonly use: (client: ProtocolClient, signal: AbortSignal) => Promise<ExitCode>;
}

/**
 * Runs a command's calls against the engine within the session's budget, by the host's clock:
 * connects, calls, closes. Prints why when the engine cannot be reached or a call fails.
 */
export async function withEngineWithin(
  host: CliHost,
  output: CliOutput,
  session: EngineSession,
): Promise<ExitCode> {
  const deadline = createDeadline({
    clock: host.clock,
    signal: new AbortController().signal,
    timeoutMs: session.budgetMs,
  });
  try {
    const connection = await connectEngine(host, deadline.signal);
    if (!connection.ok) {
      return reportUnreachable(output, connection);
    }
    try {
      return await session.use(connection.client, deadline.signal);
    } catch (error) {
      return reportCallFailure(output, error);
    } finally {
      connection.client.close();
    }
  } finally {
    deadline.clear();
  }
}

/**
 * Runs one call of a command against the engine: connects, calls, closes. Within 15 seconds, by
 * the host's clock. Prints why when the engine cannot be reached or the call fails.
 */
export async function withEngine(
  host: CliHost,
  output: CliOutput,
  use: (client: ProtocolClient, signal: AbortSignal) => Promise<ExitCode>,
): Promise<ExitCode> {
  return withEngineWithin(host, output, { budgetMs: commandBudgetMs, use });
}
