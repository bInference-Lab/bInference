import { BinferenceError } from "@binference/core";
import type { Formatter, MessageValues } from "@binference/i18n";
import type { OwnerInfo } from "@binference/protocol";
import { CommanderError } from "commander";
import { runAddressAdd, runAddressList, runAddressRemove } from "../commands/address-command.js";
import { runAgentIdentity } from "../commands/agent-identity-command.js";
import { runApproval } from "../commands/approval-command.js";
import { runBackupCreate, runBackupList } from "../commands/backup-command.js";
import { runBackupRestore } from "../commands/backup-restore-command.js";
import { runCardAnswer } from "../commands/card-answer-command.js";
import { runCeiling, runCeilingSet } from "../commands/ceiling-command.js";
import { runChat } from "../commands/chat-command.js";
import { runChatDelete } from "../commands/chat-delete-command.js";
import { runCheck } from "../commands/check-command.js";
import { runConfigGet, runConfigSet } from "../commands/config-command.js";
import { runConsole } from "../commands/console-command.js";
import {
  runCredentialDelete,
  runCredentialList,
  runCredentialSet,
} from "../commands/credential-command.js";
import { runExpose } from "../commands/expose-command.js";
import { runHealth } from "../commands/health-command.js";
import { runInitCommand } from "../commands/init-command.js";
import { runLaunch } from "../commands/launch-command.js";
import { runLimit, runLimitCancel, runLimitSet } from "../commands/limit-command.js";
import { runLogs } from "../commands/logs-command.js";
import { runMcp } from "../commands/mcp-command.js";
import { runMcpSession } from "../commands/mcp-session-command.js";
import { runMcpSetup } from "../commands/mcp-setup-command.js";
import { runModeSwitch } from "../commands/mode-command.js";
import { runOwnerKeyCreate } from "../commands/owner-key-create-command.js";
import { runPluginAdd } from "../commands/plugin-add-command.js";
import { runPluginChange, runPluginList } from "../commands/plugin-command.js";
import { runReport } from "../commands/report-command.js";
import { runRescueCancel, runRescueSet } from "../commands/rescue-command.js";
import { runReset } from "../commands/reset-command.js";
import { runFreeze, runRescue, runSafetyStatus, runUnfreeze } from "../commands/safety-command.js";
import { runServiceRemove } from "../commands/service-remove-command.js";
import {
  runShellAllowedList,
  runShellAllowedRemove,
  runShellAnswer,
  runShellRequests,
} from "../commands/shell-command.js";
import { runSignerRevoke } from "../commands/signer-revoke-command.js";
import { runSkillAccept, runSkillApply } from "../commands/skill-apply-command.js";
import { runSkillProposals, runSkillReject, runSkillShow } from "../commands/skill-command.js";
import { runStart } from "../commands/start-command.js";
import { runStatus, signalName } from "../commands/status-command.js";
import { runRestart, runStop } from "../commands/stop-command.js";
import { runTelegramPair } from "../commands/telegram-pair-command.js";
import { runUninstall } from "../commands/uninstall-command.js";
import { runUnlock } from "../commands/unlock-command.js";
import { runWalletAddress, runWalletCreate, runWalletList } from "../commands/wallet-command.js";
import { runWalletExport } from "../commands/wallet-export-command.js";
import {
  runWebhookDelete,
  runWebhookEvents,
  runWebhookList,
  runWebhookRotate,
} from "../commands/webhook-command.js";
import { runWebhookCreate } from "../commands/webhook-create-command.js";
import { platformOf } from "../compose/engine-locations.js";
import { loadConfig } from "../config/load-config.js";
import { runUpdate } from "../updates/run-update.js";
import type { ChosenCommand } from "./chosen-command.js";
import type { CliHost } from "./cli-host.js";
import { type CliOutput, createCliOutput, type ExitCode } from "./cli-output.js";
import { buildProgram } from "./cli-program.js";
import type { CommandRun } from "./command-run.js";
import { ownerFormatter } from "./owner-formatter.js";
import { systemDefaults } from "./system-defaults.js";

// Commander's codes for a help or version request it already answered.
const answered: ReadonlySet<string> = new Set(["commander.helpDisplayed", "commander.version"]);

// The owner's language and zone from config.json5, else the machine's. A config that does not
// load is the start command's to report; here it only falls back.
async function ownerOf(host: CliHost): Promise<OwnerInfo> {
  // The unlock mode plays no part in the owner's language and zone.
  const { locale, timezone } = systemDefaults(host.env, { hasDesktopSession: false });
  const machine = { locale, timezone };
  try {
    const platform = platformOf(host);
    const system = systemDefaults(host.env, platform);
    const loaded = await loadConfig({
      file: platform.stateFolder.configFile,
      env: host.env,
      sets: [],
      system,
      signal: new AbortController().signal,
    });
    return loaded.ok ? loaded.config.owner : machine;
  } catch {
    return machine;
  }
}

/** The formatter in the owner's language; UTC when the zone is one `Intl` does not know. */
async function cliFormatter(host: CliHost): Promise<Formatter> {
  return ownerFormatter(await ownerOf(host));
}

const faultMessages: Readonly<Record<string, string>> = {
  "platform.home_not_absolute": "error.homeNotAbsolute",
  "platform.workspace_not_absolute": "error.workspaceNotAbsolute",
  "platform.ipc_path_too_long": "check.pathTooLong",
  "platform.restrict_failed": "error.notWritable",
};

function reportFault(output: CliOutput, error: ErrorOptions["cause"]): ExitCode {
  const code = error instanceof BinferenceError ? error.code : "unexpected";
  // A path names the file or folder binference could not make owner-only.
  const path = error instanceof BinferenceError ? String(error.details["path"] ?? "") : "";
  output.fail({ code, key: faultMessages[code] ?? "error.unexpected", values: { code, path } });
  return 1;
}

type Runner<N extends ChosenCommand["name"]> = (
  run: CommandRun,
  chosen: Extract<ChosenCommand, { readonly name: N }>,
) => Promise<ExitCode>;

// Each command's entry, by the name commander chose.
const runners: { readonly [N in ChosenCommand["name"]]: Runner<N> } = {
  init: async ({ host, output, formatter }, chosen) =>
    runInitCommand(host, output, { flags: chosen.options, formatter }),
  start: async ({ host, output }, chosen) => runStart(host, output, chosen.options),
  stop: async ({ host, output }) => runStop(host, output),
  serviceRemove: async ({ host, output }) => runServiceRemove(host, output),
  restart: async ({ host, output }, chosen) => runRestart(host, output, chosen.options),
  status: async ({ host, output, formatter }) => {
    const message = (key: string): string => formatter.message(`cli.${key}`);
    const name = (signal: string): string => signalName(signal, message);
    return runStatus(host, output, { name, dateTime: (epochMs) => formatter.dateTime(epochMs) });
  },
  health: async ({ host, output }) => runHealth(host, output),
  report: async (context) => runReport(context),
  unlock: async (context, chosen) => runUnlock(context, chosen.options),
  logs: async ({ host, output }, chosen) => runLogs(host, output, chosen.options),
  approval: runApproval,
  confirm: runCardAnswer,
  deny: runCardAnswer,
  live: runModeSwitch,
  paper: runModeSwitch,
  walletList: runWalletList,
  walletAddress: runWalletAddress,
  walletCreate: runWalletCreate,
  walletExport: runWalletExport,
  ceiling: runCeiling,
  ceilingSet: runCeilingSet,
  freeze: runFreeze,
  unfreeze: runUnfreeze,
  rescue: async (context) => runRescue(context),
  rescueSet: runRescueSet,
  rescueCancel: async (context) => runRescueCancel(context),
  safetyStatus: async (context) => runSafetyStatus(context),
  telegramPair: async (context) => runTelegramPair(context),
  console: async (context) => runConsole(context),
  chat: async (context, chosen) => runChat(context, chosen.options),
  chatDelete: async (context, chosen) => runChatDelete(context, chosen.options),
  agentIdentity: runAgentIdentity,
  backupCreate: async (context) => runBackupCreate(context),
  backupList: async (context) => runBackupList(context),
  backupRestore: runBackupRestore,
  signerRevoke: runSignerRevoke,
  ownerKeyCreate: runOwnerKeyCreate,
  addressList: runAddressList,
  addressAdd: runAddressAdd,
  addressRemove: runAddressRemove,
  pluginList: async (context) => runPluginList(context),
  pluginAdd: async (context, chosen) => runPluginAdd(context, chosen),
  pluginEnable: runPluginChange,
  pluginDisable: runPluginChange,
  pluginRemove: runPluginChange,
  credentialList: async (context) => runCredentialList(context),
  credentialSet: async (context, chosen) =>
    runCredentialSet(context, { options: chosen.options, name: chosen.credential }),
  credentialDelete: async (context, chosen) =>
    runCredentialDelete(context, { name: chosen.credential }),
  skillProposals: runSkillProposals,
  skillShow: runSkillShow,
  skillApply: runSkillApply,
  skillReject: runSkillReject,
  skillAccept: runSkillAccept,
  shellRequests: async (context) => runShellRequests(context),
  shellAnswer: runShellAnswer,
  shellAllowedList: async (context) => runShellAllowedList(context),
  shellAllowedRemove: runShellAllowedRemove,
  webhookList: async (context) => runWebhookList(context),
  launch: async (context, chosen) => runLaunch(context, chosen.options),
  webhookCreate: async (context, chosen) => runWebhookCreate(context, chosen.options),
  webhookEvents: runWebhookEvents,
  webhookRotate: runWebhookRotate,
  webhookDelete: runWebhookDelete,
  limit: runLimit,
  limitSet: runLimitSet,
  limitCancel: runLimitCancel,
  check: runCheck,
  reset: runReset,
  expose: runExpose,
  uninstall: runUninstall,
  update: runUpdate,
  configGet: runConfigGet,
  configSet: runConfigSet,
  mcp: async (context, chosen) => runMcp(context, chosen.options),
  mcpSetup: async (context, chosen) => runMcpSetup(context, chosen.options),
  mcpSession: async (context, chosen) => runMcpSession(context, chosen.options),
};

async function runChosen<N extends ChosenCommand["name"]>(
  chosen: Extract<ChosenCommand, { readonly name: N }>,
  context: CommandRun,
): Promise<ExitCode> {
  const runner: Runner<N> = runners[chosen.name];
  return runner(context, chosen);
}

async function run(host: CliHost, chosen: ChosenCommand, formatter: Formatter): Promise<ExitCode> {
  const output = createCliOutput({ host, formatter, isJson: chosen.options.json });
  try {
    return await runChosen(chosen, { host, output, formatter });
  } catch (error) {
    return reportFault(output, error);
  }
}

/**
 * Runs the `binference` command for the host's arguments and answers its exit code: 0 done, 1 an
 * error, 2 refused by policy. A command line commander cannot read gets one message in the
 * owner's language; help and the version exit 0.
 */
export async function runCli(host: CliHost): Promise<ExitCode> {
  const formatter = await cliFormatter(host);
  const message = (key: string, values?: MessageValues): string =>
    formatter.message(`cli.${key}`, values);
  const choice: { chosen?: ChosenCommand } = {};
  const program = buildProgram({
    version: host.version,
    message,
    host,
    choose: (chosen) => {
      choice.chosen = chosen;
    },
  });
  try {
    await program.parseAsync([...host.argv], { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError && answered.has(error.code)) {
      return 0;
    }
    // Help asked for with `help`, or shown because no command was given: commander wrote it.
    if (error instanceof CommanderError && error.code === "commander.help") {
      return error.exitCode === 0 ? 0 : 1;
    }
    host.err(`${message("usage.invalid")}\n`);
    return 1;
  }
  return choice.chosen === undefined ? 1 : run(host, choice.chosen, formatter);
}
