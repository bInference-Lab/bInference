import { type CardDisplay, cardLinePieces } from "@binference/i18n";
import type { AssetInfos, PnlCardView, PortfolioView } from "@binference/protocol";
import { richHtmlOf } from "../format/rich-html.js";
import { maxMessageLength } from "../split/split-text.js";
import { callOrSay, type CommandContext, sayRefusal } from "./command-context.js";
import type { PressableCommand } from "./notice-callback.js";
import { stakingBlocks } from "./positions-staking.js";
import { goRows } from "./press-buttons.js";
import { blankLine, type ReplyLine, replyRichLines } from "./reply-lines.js";

/** One agent's P&L cards, with the info of the assets they name, and its portfolio. */
interface AgentCards {
  readonly cards: readonly PnlCardView[];
  readonly assets: AssetInfos;
  readonly portfolio: PortfolioView;
}

/** Lines that stay in one message: a section's heading, a card, or a staking part. */
type Block = readonly ReplyLine[];

// `/positions` shows the positions closed in the last 7 days (spec 4, section 5).
const closedWindowMs = 7 * 24 * 60 * 60 * 1_000;
// A P&L card's header, which shows in bold as a card's does.
const headerKeys: ReadonlySet<string> = new Set(["pnl.header", "pnl.headerClosed"]);
// The views `/positions` leads to (decision 0475).
const positionViews: readonly (readonly PressableCommand[])[] = [["balance", "orders"]];

// Every card and portfolio of every agent not archived, in each agent's order. A refused read is
// said once and shows no card.
async function everyCard(context: CommandContext): Promise<readonly AgentCards[] | undefined> {
  const listed = await callOrSay(context, "agent/list", {});
  if (listed === undefined) {
    return undefined;
  }
  const { calls, senderId, signal, nowMs } = context;
  const args = { from: Math.max(0, nowMs - closedWindowMs), to: nowMs, cards: true };
  const agents = listed.items.filter(({ archivedAt }) => archivedAt === undefined);
  const answers = await Promise.all(
    agents.map(async ({ agent }) =>
      Promise.all([
        calls.call({ op: "portfolio/pnl", args: { agent, ...args }, senderId }, { signal }),
        calls.call({ op: "portfolio/get", args: { agent }, senderId }, { signal }),
      ]),
    ),
  );
  const refused = answers.flat().find((answer) => !answer.ok);
  if (refused !== undefined && !refused.ok) {
    await sayRefusal(context, refused.error);
    return undefined;
  }
  return answers.flatMap(([pnl, portfolio]) =>
    pnl.ok && portfolio.ok
      ? [{ cards: pnl.value.cards ?? [], assets: pnl.value.assets, portfolio: portfolio.value }]
      : [],
  );
}

function cardBlock(card: PnlCardView, display: CardDisplay): Block {
  return card.lines.map((line) => ({
    pieces: cardLinePieces(line, display),
    ...(headerKeys.has(line.key) ? { look: "heading" as const } : {}),
  }));
}

// One mode's section: its heading, then each card, then the staking and the bridges in transit.
function sectionOf(
  context: CommandContext,
  read: readonly AgentCards[],
  mode: "paper" | "live",
): readonly Block[] {
  const cards = read.flatMap(({ cards: modeCards, assets }) => {
    const display = { formatter: context.formatter, assets };
    return modeCards
      .filter(({ paper }) => paper === (mode === "paper"))
      .map((card) => cardBlock(card, display));
  });
  const elsewhere = read.flatMap(({ portfolio }) => stakingBlocks(context, portfolio, mode));
  const blocks = [...cards, ...elsewhere];
  return blocks.length === 0
    ? []
    : [[context.heading("cmd.positions.section", { mode })], ...blocks];
}

// The messages: as many whole blocks each as fit in one Telegram message, a blank line between
// them, so no card is split.
function pagesOf(context: CommandContext, blocks: readonly Block[]): readonly Block[] {
  const fits = (page: Block): boolean =>
    richHtmlOf(replyRichLines(page, context.formatter)).length <= maxMessageLength;
  const pages: Block[] = [];
  for (const block of blocks) {
    const last = pages.at(-1);
    const joined = last === undefined ? block : [...last, blankLine, ...block];
    if (last !== undefined && fits(joined)) {
      pages[pages.length - 1] = joined;
    } else {
      pages.push(block);
    }
  }
  return pages;
}

/**
 * `/positions`: each position of every agent not archived as its P&L card (spec 4, sections 3.7
 * and 5), drawn by the engine, its header in bold: open ones first, then those closed in the last
 * 7 days, then each mode's staking and its bridges in transit from `portfolio/get`. Live cards
 * come under their heading before the paper ones under theirs, never added together. Each
 * message holds as many whole cards as fit in 4,096 characters of Telegram HTML; the last one's
 * buttons open `/balance` and `/orders`.
 */
export async function runPositions(context: CommandContext): Promise<void> {
  const read = await everyCard(context);
  if (read === undefined) {
    return;
  }
  const buttons = goRows(context.words, positionViews);
  const blocks = [...sectionOf(context, read, "live"), ...sectionOf(context, read, "paper")];
  if (blocks.length === 0) {
    await context.say(context.words("cmd.positions.empty"), { buttons });
    return;
  }
  const pages = pagesOf(context, blocks);
  // Each page goes after the one before it, so the cards keep their order in the chat.
  await pages.reduce(async (before: Promise<void>, page, at) => {
    await before;
    await context.sayLines(page, at === pages.length - 1 ? { buttons } : {});
  }, Promise.resolve());
}
