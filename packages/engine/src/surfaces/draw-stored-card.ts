import type { ChainRegistry } from "@binference/chain";
import { BinferenceError, idSchema } from "@binference/core";
import type { AssetInfos } from "@binference/protocol";
import type { AgentSettings } from "../agents/agent-record.js";
import { assetsOfLine } from "../confirmations/card-line.js";
import { type Card, type CardRoleWallet, drawCard } from "../confirmations/draw-card.js";
import { isFirstLiveCard } from "../confirmations/first-live-card.js";
import { roleWalletIn } from "../install/role-wallet.js";
import type { CardRecord } from "../intents/card-record.js";
import type { IntentRecord } from "../intents/intent-record.js";
import { intentAssetInfos } from "../money-path/asset-infos.js";
import type { AccessStore, AgentStore, InstallStore, IntentStore } from "../ports.js";
import type { VenueHost } from "../venues/venue-host.js";
import { cardFactsOf } from "./card-facts-of.js";

/** What drawing a card version from its stored intent reads. */
export interface StoredCardReads {
  readonly intents: IntentStore;
  readonly agents: AgentStore;
  /** The client tokens and console devices, whose labels name who proposed an intent. */
  readonly access: Pick<AccessStore, "listTokens" | "findDevice">;
  /**
   * The install's wallets, whose launch wallets a card names (decision 0217) and whose label a
   * bridge's refund names.
   */
  readonly install: Pick<InstallStore, "read">;
  readonly chains: ChainRegistry;
  /** Which venues declare that their trade calls carry no deadline, for the card's warning. */
  readonly venues: Pick<VenueHost, "hasNoDeadline">;
  /** Whether the engine is locked now, which a card's `locked` auto mode line reads. */
  readonly isLocked?: () => boolean;
}

/** A stored intent and one of its card versions. */
export interface StoredCard {
  readonly record: IntentRecord;
  readonly card: CardRecord;
}

/** A card version as the engine draws it, with the info of every asset it names. */
export interface DrawnVersion {
  readonly card: Card;
  readonly assets: AssetInfos;
}

interface Call {
  readonly signal: AbortSignal;
}

async function settingsOf(
  reads: StoredCardReads,
  record: IntentRecord,
  call: Call,
): Promise<AgentSettings> {
  const settings = await reads.agents.get(record.agentId, call);
  if (settings === undefined) {
    throw new BinferenceError({
      code: "engine.agent_missing",
      message: `The agent of intent ${record.id} is not stored.`,
      details: { intent: record.id },
    });
  }
  return settings;
}

// Who proposed the intent, as an auto mode line names an MCP proposal's client: the label of the
// client token or console device that called, Telegram, or binference for the engine itself.
async function clientOf(reads: StoredCardReads, record: IntentRecord, call: Call): Promise<string> {
  const ref = record.proposer;
  if (ref === "telegram" || ref === "engine") {
    return ref === "telegram" ? "Telegram" : "binference";
  }
  const device = idSchema("dev").safeParse(ref);
  if (device.success) {
    return (await reads.access.findDevice(device.data, call))?.label ?? ref;
  }
  const tokens = await reads.access.listTokens(call);
  return tokens.find((token) => token.id === ref)?.label ?? ref;
}

// The agent's launch or bridge wallet the intent runs from, which its card names (decisions 0217
// and 0307); nothing for any other wallet.
async function roleWalletNamed(
  reads: StoredCardReads,
  record: IntentRecord,
  call: Call,
): Promise<{ readonly roleWallet?: CardRoleWallet }> {
  const { wallets } = await reads.install.read(call);
  const role = wallets.find((wallet) => wallet.id === record.walletId)?.role;
  const own = role === undefined ? undefined : roleWalletIn(wallets, record.agentId, role);
  return role === undefined || own?.id !== record.walletId
    ? {}
    : { roleWallet: { role, label: own.label } };
}

/**
 * A card version drawn from its stored intent, with the info of every asset it names: the
 * registry's, or what the intent stored of an unlisted token at its proposal (decision 0199).
 * `undefined` for an intent the engine draws no card for. Throws `engine.agent_missing` when the
 * intent's agent is not stored.
 */
export async function drawStoredCard(
  reads: StoredCardReads,
  stored: StoredCard,
  call: Call,
): Promise<DrawnVersion | undefined> {
  const { intents, chains, venues } = reads;
  const { record, card } = stored;
  const settings = await settingsOf(reads, record, call);
  const isFirstLive = await isFirstLiveCard(intents, record, call);
  const cards = card.version > 1 ? await intents.cards(record.id, call) : [];
  const previous = cards.find((each) => each.version === card.version - 1);
  const client = card.autoAsk === "mcp" ? await clientOf(reads, record, call) : "";
  const named = await roleWalletNamed(reads, record, call);
  const locked = reads.isLocked === undefined ? {} : { isLocked: reads.isLocked() };
  const source = {
    record,
    card,
    settings,
    isFirstLive,
    chains,
    venues,
    client,
    ...named,
    ...locked,
  };
  const facts = cardFactsOf(previous === undefined ? source : { ...source, previous });
  if (facts === undefined) {
    return undefined;
  }
  const drawn = drawCard(facts);
  const assets = intentAssetInfos(chains, record, drawn.lines.flatMap(assetsOfLine));
  return { card: drawn, assets };
}
