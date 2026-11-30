import type { ChainRef, ChainRegistry } from "@binference/chain";
import { cardLinePieces, stakeLines, transitLine } from "@binference/i18n";
import type { PortfolioView } from "@binference/protocol";
import type { CommandContext } from "./command-context.js";
import type { ReplyLine } from "./reply-lines.js";

// A chain as a reply names it: the registry's name, or its reference when the registry lacks it.
function chainName(chains: ChainRegistry, chain: ChainRef): string {
  const registered = chains.get(chain);
  return registered.ok ? registered.value.definition.name : chain;
}

// A heading and its lines as one block, or none without a line.
function blockOf(
  heading: ReplyLine,
  lines: readonly ReplyLine[],
): readonly (readonly ReplyLine[])[] {
  return lines.length === 0 ? [] : [[heading, ...lines]];
}

/**
 * One mode's staking and bridges in transit under `/positions` (spec 4, section 5), from
 * `portfolio/get`: each stake's units as the coin they are worth and their dollars, its unbonding
 * parts and what a claim takes now, then each bridge in transit with its recipient, destination
 * chain and since when. Bridges are live only, so a paper mode shows none. Each is one block
 * under its heading in bold, none when it holds nothing.
 */
export function stakingBlocks(
  context: CommandContext,
  view: PortfolioView,
  mode: "paper" | "live",
): readonly (readonly ReplyLine[])[] {
  const isPaper = mode === "paper";
  const display = { formatter: context.formatter, assets: view.assets };
  const stakes = (view.staking ?? []).filter((stake) => stake.paper === isPaper);
  const transits = isPaper ? [] : (view.inTransit ?? []);
  const shown = (line: Parameters<typeof cardLinePieces>[0]): ReplyLine => ({
    pieces: cardLinePieces(line, display),
  });
  return [
    ...blockOf(
      context.heading("cmd.positions.staking"),
      stakes.flatMap((stake) => stakeLines(view, stake)).map(shown),
    ),
    ...blockOf(
      context.heading("cmd.positions.inTransit"),
      transits.map((transit) =>
        shown(transitLine(view, transit, chainName(context.chains, transit.toChain))),
      ),
    ),
  ];
}
