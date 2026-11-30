import { amountValue, type CardDisplay, cardLinePieces } from "@binference/i18n";
import type { BalanceView, CardValueView, PortfolioView, ProtocolId } from "@binference/protocol";
import { callOrSay, type CommandContext } from "./command-context.js";
import type { PressableCommand } from "./notice-callback.js";
import { goRows } from "./press-buttons.js";
import { blankLine, type ReplyLine } from "./reply-lines.js";

type Values = Readonly<Record<string, CardValueView>>;

/** A wallet's part of the portfolio: its paper or its live holdings. */
interface WalletPart<T> {
  readonly wallet: ProtocolId<"wallet">;
  readonly isPaper: boolean;
  readonly items: readonly T[];
}

// `/balance` names a wallet's top holdings by value.
const topHoldings = 5;
const indent = "  ";

// Each wallet's paper and live holdings apart, in the order the portfolio first names them.
function partsOf<T extends { readonly wallet: ProtocolId<"wallet">; readonly paper: boolean }>(
  items: readonly T[],
): readonly WalletPart<T>[] {
  const keys = [...new Set(items.map((item) => `${item.wallet} ${String(item.paper)}`))];
  return keys.flatMap((key) => {
    const inPart = items.filter((item) => `${item.wallet} ${String(item.paper)}` === key);
    const [first] = inPart;
    return first === undefined
      ? []
      : [{ wallet: first.wallet, isPaper: first.paper, items: inPart }];
  });
}

// Each wallet's label, or its id when the wallets cannot be read.
async function labelsOf(context: CommandContext): Promise<ReadonlyMap<string, string>> {
  const { calls, senderId, signal } = context;
  const listed = await calls.call({ op: "wallet/list", args: {}, senderId }, { signal });
  const wallets = listed.ok ? listed.value.items : [];
  return new Map(wallets.map((wallet) => [wallet.wallet, wallet.label]));
}

function line(display: CardDisplay, key: string, values: Values): ReplyLine {
  return { pieces: cardLinePieces({ key, values }, display) };
}

function indented(shown: ReplyLine): ReplyLine {
  return { pieces: [{ kind: "words", text: indent }, ...shown.pieces] };
}

function modeValue(mode: "paper" | "live"): CardValueView {
  const choice = { type: "choice", choice: mode } as const;
  return { type: "line", line: { key: "cmd.mode", values: { mode: choice } } };
}

const usd = (usdMicros: bigint): CardValueView => ({ type: "usd", usdMicros });

function walletValues<T>(part: WalletPart<T>, labels: ReadonlyMap<string, string>): Values {
  return {
    wallet: { type: "text", text: labels.get(part.wallet) ?? part.wallet },
    mode: modeValue(part.isPaper ? "paper" : "live"),
  };
}

function holdingLine(display: CardDisplay, balance: BalanceView): ReplyLine {
  const amount = amountValue(balance.amount, display.assets);
  return balance.usdMicros === undefined
    ? line(display, "cmd.balance.noPrice", { amount })
    : line(display, "cmd.balance.holding", {
        amount,
        value: { type: "usd", usdMicros: balance.usdMicros },
      });
}

// The holdings with the highest value first; one without a price comes last.
function byValue(left: BalanceView, right: BalanceView): number {
  const [a, b] = [left.usdMicros ?? -1n, right.usdMicros ?? -1n];
  if (a === b) {
    return 0;
  }
  return b > a ? 1 : -1;
}

interface PartDisplay {
  readonly context: CommandContext;
  readonly display: CardDisplay;
  readonly labels: ReadonlyMap<string, string>;
}

// A wallet's part in bold, its top holdings under it, and a blank line after them.
function balancePartLines(on: PartDisplay, part: WalletPart<BalanceView>): readonly ReplyLine[] {
  const total = part.items.reduce((sum, balance) => sum + (balance.usdMicros ?? 0n), 0n);
  const holdings = part.items.toSorted(byValue);
  const more = holdings.length - topHoldings;
  const heading = line(on.display, "cmd.balance.wallet", {
    ...walletValues(part, on.labels),
    total: { type: "usd", usdMicros: total },
  });
  const named = holdings.slice(0, topHoldings).map((balance) => holdingLine(on.display, balance));
  const rest = more > 0 ? [on.context.line("cmd.balance.more", { count: more })] : [];
  return [{ ...heading, isHeading: true }, ...[...named, ...rest].map(indented), blankLine];
}

// The live total and the paper total, each on its own line and never added together.
function totalLines(display: CardDisplay, view: PortfolioView): readonly ReplyLine[] {
  const total = (mode: "paper" | "live", usdMicros: bigint): ReplyLine =>
    line(display, "cmd.balance.total", { mode: modeValue(mode), total: usd(usdMicros) });
  const live = view.balances.some(({ paper }) => !paper)
    ? [total("live", view.totalUsdMicros)]
    : [];
  const paper =
    view.paperTotalUsdMicros === undefined ? [] : [total("paper", view.paperTotalUsdMicros)];
  return [...live, ...paper];
}

// The views `/balance` leads to (decision 0475).
const balanceViews: readonly (readonly PressableCommand[])[] = [["positions", "wallet"]];

/**
 * `/balance`: each wallet's total in USD in bold and its top holdings by value (spec 4, section
 * 5), live holdings before paper ones, then the live total and the paper total apart. Its buttons
 * open `/positions` and `/wallet`.
 */
export async function runBalance(context: CommandContext): Promise<void> {
  const view = await callOrSay(context, "portfolio/get", {});
  if (view === undefined) {
    return;
  }
  const buttons = goRows(context.words, balanceViews);
  if (view.balances.length === 0) {
    await context.say(context.words("cmd.balance.empty"), { buttons });
    return;
  }
  const on = {
    context,
    display: { formatter: context.formatter, assets: view.assets },
    labels: await labelsOf(context),
  };
  const lines = partsOf(view.balances).flatMap((part) => balancePartLines(on, part));
  await context.sayLines([...lines, ...totalLines(on.display, view)], { buttons });
}
