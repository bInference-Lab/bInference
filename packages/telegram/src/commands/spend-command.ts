import { dayStartOf, monthStartOf, nextDayStartOf } from "@binference/i18n";
import type { ResultOf } from "@binference/protocol";
import { agentNames } from "./agent-names.js";
import { callOrSay, type CommandContext } from "./command-context.js";
import { blankLine, looked, type ReplyLine } from "./reply-lines.js";

type UsageView = ResultOf<"usage/get">;
type UsageRow = UsageView["rows"][number];
type UsageBudget = UsageView["budgets"][number];

// The models that cost the most this month, at most this many, so the reply stays short.
const topModels = 3;

function sumOf(rows: readonly UsageRow[]): bigint {
  return rows.reduce((sum, { usdMicros }) => sum + usdMicros, 0n);
}

// Each model's spend over the rows, the costliest first.
function byModel(rows: readonly UsageRow[]): readonly (readonly [string, bigint])[] {
  const sums = new Map<string, bigint>();
  for (const { model, usdMicros } of rows) {
    sums.set(model, (sums.get(model) ?? 0n) + usdMicros);
  }
  return [...sums].toSorted(([, left], [, right]) => Number(right > left) - Number(right < left));
}

/** The owner's day and month, as `/spend` counts them. */
interface SpendTimes {
  readonly todayMs: number;
  readonly resumesAt: number;
}

/** What one agent's lines are drawn from: its name, the month's rows and the owner's day. */
interface AgentSpend {
  readonly name: string;
  readonly rows: readonly UsageRow[];
  readonly times: SpendTimes;
}

// One agent's spend under its name in bold: today against its budget, a quote while chat waits
// for the next day, this month, then the models that cost the most.
function agentLines(
  context: CommandContext,
  budget: UsageBudget,
  spend: AgentSpend,
): readonly ReplyLine[] {
  const { line, formatter } = context;
  const rows = spend.rows.filter((row) => row.agent === budget.agent);
  const today = rows.filter((row) => row.dayAt >= spend.times.todayMs);
  const models = byModel(rows).slice(0, topModels);
  const paused = line("cmd.spend.paused", { when: formatter.dateTime(spend.times.resumesAt) });
  return [
    blankLine,
    context.heading("cmd.spend.heading", { agent: spend.name }),
    looked(
      line("cmd.spend.today", {
        spent: formatter.usd(sumOf(today)),
        budget: formatter.usd(budget.dailyUsdMicros),
        left: formatter.usd(budget.leftUsdMicros),
      }),
      "strong",
    ),
    ...(budget.leftUsdMicros > 0n ? [] : [looked(paused, "quote")]),
    looked(line("cmd.spend.month", { spent: formatter.usd(sumOf(rows)) }), "strong"),
    ...models.map(([model, spent]) =>
      line("cmd.spend.model", { model, spent: formatter.usd(spent) }),
    ),
  ];
}

/**
 * `/spend`: each agent's model spend today against its daily budget, what is left, and when chat
 * resumes once it is spent; then its spend this month and the models that cost the most, read
 * from `usage/get` over the owner's days.
 */
export async function runSpend(context: CommandContext): Promise<void> {
  const { nowMs, timeZone } = context;
  const range = { from: monthStartOf(nowMs, timeZone), to: nowMs + 1 };
  const usage = await callOrSay(context, "usage/get", range);
  if (usage === undefined) {
    return;
  }
  if (usage.budgets.length === 0) {
    await context.say(context.words("cmd.spend.none"));
    return;
  }
  const times = {
    todayMs: dayStartOf(nowMs, timeZone),
    resumesAt: nextDayStartOf(nowMs, timeZone),
  };
  const names = await agentNames(context);
  const lines = usage.budgets.flatMap((budget) =>
    agentLines(context, budget, {
      name: names.get(budget.agent) ?? budget.agent,
      rows: usage.rows,
      times,
    }),
  );
  await context.sayLines(lines.slice(1));
}
