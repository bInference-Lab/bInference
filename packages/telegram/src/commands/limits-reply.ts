import { type LimitField, limitLines, limitUnits } from "@binference/i18n";
import type { LimitChanges, LimitsView } from "@binference/protocol";
import type { CommandContext } from "./command-context.js";
import { blankLine, type ReplyLine } from "./reply-lines.js";

type Field = LimitField | "gasReserve";

/** One line of a part of `/limits`: its message, and the limit each of its values reads. */
interface PartLine {
  readonly key: string;
  readonly values: Readonly<Record<string, Field>>;
  /** A list, such as the venues, stays plain; an amount, a rate or a time stands out in bold. */
  readonly isList?: true;
}

/** A part of `/limits` under its heading. */
interface Part {
  readonly heading: string;
  readonly lines: readonly PartLine[];
}

// The limits in the parts the owner reads them by: what a trade may do, where it may trade, how
// cards wait, how auto orders run, and what the agent spends.
const parts: readonly Part[] = [
  {
    heading: "cmd.limits.trades",
    lines: [
      { key: "cmd.limits.perTrade", values: { value: "perTradeUsdMicros" } },
      { key: "cmd.limits.perDay", values: { value: "rollingDayUsdMicros" } },
      {
        key: "cmd.limits.slippage",
        values: { verified: "slippageRegistryBps", other: "slippageOtherBps" },
      },
      { key: "cmd.limits.impactTax", values: { impact: "priceImpactBps", tax: "taxBps" } },
      { key: "cmd.limits.liquidity", values: { value: "liquidityFloorUsdMicros" } },
    ],
  },
  {
    heading: "cmd.limits.reach",
    lines: [
      { key: "cmd.limits.venues", values: { value: "venues" }, isList: true },
      { key: "cmd.limits.tokens", values: { value: "allowTokens" }, isList: true },
      { key: "cmd.limits.denied", values: { value: "denyTokens" }, isList: true },
    ],
  },
  {
    heading: "cmd.limits.cards",
    lines: [
      {
        key: "cmd.limits.cardWaits",
        values: { trade: "cardTradeExpirySeconds", other: "cardOtherExpirySeconds" },
      },
      {
        key: "cmd.limits.requote",
        values: { after: "requoteAfterSeconds", tolerance: "requoteToleranceBps" },
      },
    ],
  },
  {
    heading: "cmd.limits.orders",
    lines: [
      { key: "cmd.limits.orderDays", values: { value: "orderExpiryDays" } },
      {
        key: "cmd.limits.copy",
        values: { perBuy: "copyPerBuyUsdMicros", perDay: "copyPerLeaderDayUsdMicros" },
      },
    ],
  },
  {
    heading: "cmd.limits.agent",
    lines: [
      { key: "cmd.limits.budget", values: { value: "modelBudgetUsdMicros" } },
      { key: "cmd.limits.gas", values: { value: "gasReserve" } },
    ],
  },
];

/** Each limit's value as the owner reads it, by its field; every chain's gas reserve in one. */
function valuesOf(context: CommandContext, changes: LimitChanges): ReadonlyMap<Field, string> {
  const display = { formatter: context.formatter, chains: context.chains };
  const values = new Map<Field, string>();
  for (const line of limitLines(changes, display)) {
    const before = values.get(line.field);
    values.set(line.field, before === undefined ? line.value : `${before}, ${line.value}`);
  }
  return values;
}

// A part's line with its values, or none when the view holds one of them not.
function partLine(
  context: CommandContext,
  values: ReadonlyMap<Field, string>,
  spec: PartLine,
): readonly ReplyLine[] {
  const shown: Record<string, string> = {};
  for (const [name, field] of Object.entries(spec.values)) {
    const value = values.get(field);
    if (value === undefined) {
      return [];
    }
    shown[name] = value;
  }
  const line = context.line(spec.key, shown);
  return [spec.isList === true ? line : { pieces: line.pieces, look: "strong" }];
}

function partLines(context: CommandContext, view: LimitsView): readonly ReplyLine[] {
  const values = valuesOf(context, view);
  const lines: ReplyLine[] = [];
  for (const part of parts) {
    const shown = part.lines.flatMap((spec) => partLine(context, values, spec));
    if (shown.length > 0) {
      lines.push(blankLine, context.heading(part.heading), ...shown);
    }
  }
  return lines;
}

// What a list adds and drops; a list that was or becomes empty, which means every token or none,
// reads whole as before and after.
function listChange(before: readonly string[], after: readonly string[]) {
  const added = after.filter((item) => !before.includes(item));
  const removed = before.filter((item) => !after.includes(item));
  const isWhole = before.length === 0 || after.length === 0;
  return { added, removed, isWhole };
}

// Whether a list's change adds items, drops them, or both.
function changeKind(added: readonly string[], removed: readonly string[]): string {
  if (removed.length === 0) {
    return "adds";
  }
  return added.length === 0 ? "drops" : "both";
}

/** One limit that waits: its field, the limits in effect, and the changes that wait. */
interface Waiting {
  readonly field: Field;
  readonly view: LimitsView;
  readonly changes: LimitChanges;
}

// One limit that waits, as it changes: a value from what it is now to the new one, a list by what
// it adds and drops.
function changeLine(context: CommandContext, waiting: Waiting): readonly ReplyLine[] {
  const { field, view, changes } = waiting;
  const name = context.words("limit.name", { field });
  const before = view[field];
  const after = changes[field];
  if (Array.isArray(before) && Array.isArray(after)) {
    const { added, removed, isWhole } = listChange(before, after);
    if (!isWhole) {
      const change = changeKind(added, removed);
      const lists = { added: added.join(", "), removed: removed.join(", ") };
      return [context.line("cmd.limits.listChange", { name, change, ...lists })];
    }
  }
  const from = valuesOf(context, { [field]: before }).get(field) ?? "";
  const to = valuesOf(context, { [field]: after }).get(field) ?? "";
  return [context.line("cmd.limits.change", { name, from, to })];
}

function waitingLines(context: CommandContext, view: LimitsView): readonly ReplyLine[] {
  const { pending } = view;
  if (pending === undefined) {
    return [];
  }
  const fields: readonly Field[] = [...limitUnits.map((unit) => unit.field), "gasReserve"];
  const changed = fields.filter((field) => pending.changes[field] !== undefined);
  const when = context.formatter.dateTime(pending.effectiveAt);
  return [
    blankLine,
    context.heading("cmd.limits.waiting", { when }),
    ...changed.flatMap((field) => changeLine(context, { field, view, changes: pending.changes })),
    { pieces: context.line("cmd.limits.notYou").pieces, look: "quote" },
  ];
}

/**
 * `/limits` as the owner reads it: the agent's name in bold, then its limits in parts under bold
 * headings (trades, venues and tokens, cards, auto orders, the model and gas) with each amount,
 * rate and time in bold, then looser limits that wait, each as it changes, with what to do if
 * the owner did not ask for them, and a note on the halving buttons in italics.
 */
export function limitsReply(
  context: CommandContext,
  view: LimitsView,
  agentName: string,
): readonly ReplyLine[] {
  return [
    context.heading("cmd.limits.heading", { agent: agentName }),
    ...partLines(context, view),
    ...waitingLines(context, view),
    blankLine,
    { pieces: context.line("cmd.limits.tapToHalve").pieces, look: "note" },
  ];
}
