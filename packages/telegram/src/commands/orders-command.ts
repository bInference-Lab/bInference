import { cardLinePieces, orderLineParts } from "@binference/i18n";
import { callOrSay, type CommandContext } from "./command-context.js";
import type { PressableCommand } from "./notice-callback.js";
import { goRows } from "./press-buttons.js";
import { blankLine, type ReplyLine } from "./reply-lines.js";

// The views `/orders` leads to (decision 0475).
const orderViews: readonly (readonly PressableCommand[])[] = [["positions", "balance"]];

/**
 * `/orders`: the active auto orders (spec 4, section 5), how many in bold, then each in two
 * lines, its kind, side, token and mode in bold over its trigger, fills and end, apart from the
 * next. Its buttons open `/positions` and `/balance`.
 */
export async function runOrders(context: CommandContext): Promise<void> {
  const page = await callOrSay(context, "order/list", { state: "active" });
  if (page === undefined) {
    return;
  }
  const buttons = goRows(context.words, orderViews);
  if (page.items.length === 0) {
    await context.say(context.words("cmd.orders.none"), { buttons });
    return;
  }
  const display = { formatter: context.formatter, assets: page.assets ?? {} };
  const orders = page.items.flatMap((order): readonly ReplyLine[] => {
    const { title, detail } = orderLineParts(order, display);
    return [
      blankLine,
      { pieces: cardLinePieces(title, display), look: "heading" },
      { pieces: cardLinePieces(detail, display) },
    ];
  });
  const heading = context.heading("cmd.orders.heading", { count: page.items.length });
  await context.sayLines([heading, ...orders], { buttons });
}
