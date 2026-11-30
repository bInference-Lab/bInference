import { orderLineText } from "@binference/i18n";
import { callOrSay, type CommandContext } from "./command-context.js";
import type { PressableCommand } from "./notice-callback.js";
import { goRows } from "./press-buttons.js";

// The views `/orders` leads to (decision 0475).
const orderViews: readonly (readonly PressableCommand[])[] = [["positions", "balance"]];

/**
 * `/orders`: the active auto orders with their triggers and fills (spec 4, section 5). Its buttons
 * open `/positions` and `/balance`.
 */
export async function runOrders(context: CommandContext): Promise<void> {
  const page = await callOrSay(context, "order/list", { state: "active" });
  if (page === undefined) {
    return;
  }
  const display = { formatter: context.formatter, assets: page.assets ?? {} };
  const lines = page.items.map((order) => orderLineText(order, display));
  await context.say(lines.length === 0 ? context.words("cmd.orders.none") : lines.join("\n"), {
    buttons: goRows(context.words, orderViews),
  });
}
