import type { MessageValues } from "@binference/i18n";
import type { ProtocolId, ShellAnswer } from "@binference/protocol";
import type {
  AddressAddFlags,
  AgentIdentityFlags,
  WalletCreateFlags,
  AgentFlags,
  CeilingSetFlags,
  CheckFlags,
  CommonOptions,
  ConfigSetFlags,
  ExposeFlags,
  InitFlags,
  LogsFlags,
  StartFlags,
  UninstallFlags,
  WalletAddressFlags,
} from "./cli-flags.schema.js";
import type { CliHost } from "./cli-host.js";
import type { LaunchFlags } from "./launch-flags.schema.js";
import type { McpFlags, McpSessionFlags, McpSetupFlags } from "./mcp-flags.schema.js";
import type { PluginAddFlags } from "./plugin-flags.schema.js";
import type { SkillProposalsFlags, SkillRejectFlags } from "./skill-flags.schema.js";
import type { UpdateFlags } from "./update-flags.schema.js";
import type { WebhookCreateFlags, WebhookEventsFlags } from "./webhook-flags.schema.js";

/** The approval mode `binference approval` sets. */
export type ApprovalModeChoice = "manual" | "auto";

/** The command that runs, with its options checked. */
export type ChosenCommand =
  | { readonly name: "init"; readonly options: InitFlags }
  | { readonly name: "start"; readonly options: StartFlags }
  | { readonly name: "restart"; readonly options: StartFlags }
  | { readonly name: "stop" | "serviceRemove"; readonly options: CommonOptions }
  | { readonly name: "status" | "health" | "report"; readonly options: CommonOptions }
  | { readonly name: "unlock"; readonly options: CommonOptions }
  | { readonly name: "logs"; readonly options: LogsFlags }
  | {
      readonly name: "approval";
      readonly options: AgentFlags;
      /** The mode to set; the command shows the mode when left out. */
      readonly mode?: ApprovalModeChoice;
    }
  | {
      readonly name: "confirm" | "deny";
      readonly options: CommonOptions;
      readonly intent: ProtocolId<"intent">;
    }
  | { readonly name: "live" | "paper" | "walletList"; readonly options: AgentFlags }
  | { readonly name: "chat"; readonly options: AgentFlags }
  | { readonly name: "chatDelete"; readonly options: AgentFlags }
  | { readonly name: "agentIdentity"; readonly options: AgentIdentityFlags }
  | {
      readonly name: "walletAddress" | "walletExport" | "ceiling";
      readonly options: WalletAddressFlags;
    }
  | { readonly name: "walletCreate"; readonly options: WalletCreateFlags }
  | { readonly name: "ceilingSet"; readonly options: CeilingSetFlags }
  | { readonly name: "freeze" | "unfreeze"; readonly options: AgentFlags }
  | { readonly name: "rescue" | "rescueCancel" | "safetyStatus"; readonly options: CommonOptions }
  | { readonly name: "telegramPair" | "console"; readonly options: CommonOptions }
  | { readonly name: "backupCreate" | "backupList"; readonly options: CommonOptions }
  | { readonly name: "backupRestore"; readonly options: StartFlags; readonly file: string }
  | { readonly name: "reset"; readonly options: StartFlags }
  | { readonly name: "expose"; readonly options: ExposeFlags }
  | { readonly name: "signerRevoke"; readonly options: CommonOptions; readonly signer: string }
  | { readonly name: "ownerKeyCreate"; readonly options: CommonOptions }
  | { readonly name: "rescueSet"; readonly options: CommonOptions; readonly address: string }
  | { readonly name: "addressList" | "limit" | "limitCancel"; readonly options: AgentFlags }
  | { readonly name: "limitSet"; readonly options: AgentFlags; readonly sets: readonly string[] }
  | { readonly name: "addressAdd"; readonly options: AddressAddFlags; readonly address: string }
  | {
      readonly name: "addressRemove";
      readonly options: CommonOptions;
      readonly entry: ProtocolId<"addressBook">;
    }
  | { readonly name: "pluginList"; readonly options: CommonOptions }
  | { readonly name: "pluginAdd"; readonly options: PluginAddFlags; readonly source: string }
  | {
      readonly name: "pluginEnable" | "pluginDisable" | "pluginRemove";
      readonly options: CommonOptions;
      readonly plugin: string;
    }
  | { readonly name: "credentialList"; readonly options: CommonOptions }
  | {
      readonly name: "credentialSet";
      readonly options: CommonOptions & { readonly allowHost: readonly string[] };
      readonly credential: string;
    }
  | {
      readonly name: "credentialDelete";
      readonly options: CommonOptions;
      readonly credential: string;
    }
  | { readonly name: "skillProposals"; readonly options: SkillProposalsFlags }
  | {
      readonly name: "skillShow" | "skillApply";
      readonly options: CommonOptions;
      readonly proposal: ProtocolId<"skillProposal">;
    }
  | {
      readonly name: "skillReject";
      readonly options: SkillRejectFlags;
      readonly proposal: ProtocolId<"skillProposal">;
    }
  | { readonly name: "skillAccept"; readonly options: AgentFlags; readonly skill: string }
  | { readonly name: "shellRequests" | "shellAllowedList"; readonly options: CommonOptions }
  | {
      readonly name: "shellAnswer";
      readonly options: CommonOptions;
      readonly request: ProtocolId<"shellRequest">;
      readonly answer: ShellAnswer;
    }
  | {
      readonly name: "shellAllowedRemove";
      readonly options: CommonOptions;
      readonly allowed: ProtocolId<"allowedCommand">;
    }
  | { readonly name: "webhookList"; readonly options: CommonOptions }
  | { readonly name: "launch"; readonly options: LaunchFlags }
  | { readonly name: "webhookCreate"; readonly options: WebhookCreateFlags }
  | {
      readonly name: "webhookEvents";
      readonly options: WebhookEventsFlags;
      readonly rule: ProtocolId<"webhookRule">;
    }
  | {
      readonly name: "webhookRotate" | "webhookDelete";
      readonly options: CommonOptions;
      readonly rule: ProtocolId<"webhookRule">;
    }
  | { readonly name: "check"; readonly options: CheckFlags }
  | { readonly name: "uninstall"; readonly options: UninstallFlags }
  | { readonly name: "update"; readonly options: UpdateFlags }
  | { readonly name: "configGet"; readonly options: CommonOptions; readonly key?: string }
  | {
      readonly name: "configSet";
      readonly options: ConfigSetFlags;
      readonly key: string;
      /** The value as typed; a secret source flag stands in for it. */
      readonly value?: string;
    }
  | { readonly name: "mcp"; readonly options: McpFlags }
  | { readonly name: "mcpSetup"; readonly options: McpSetupFlags }
  | { readonly name: "mcpSession"; readonly options: McpSessionFlags };

/** What the program is built from. */
export interface ProgramOptions {
  readonly version: string;
  /** A message of the `cli` area in the owner's language, with its values. */
  readonly message: (key: string, values?: MessageValues) => string;
  readonly host: Pick<CliHost, "out" | "err">;
  /** Receives the command commander chose, before it runs. */
  readonly choose: (command: ChosenCommand) => void;
}
