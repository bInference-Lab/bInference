import { type Command, Option, type OptionValues } from "commander";
import type { ProgramOptions } from "./chosen-command.js";
import { addSet, agentOption, idOf, withCommon } from "./command-options.js";
import { launchFlagsSchema } from "./launch-flags.schema.js";

/**
 * Adds `launch`: the owner's token launch from the terminal, with its picture uploaded, its first
 * buy and the owner's dollar value of it (decision 0478), then its card to confirm.
 */
export function addLaunchCommand(program: Command, options: ProgramOptions): void {
  const { message, choose } = options;
  withCommon(program.command("launch").description(message("command.launch")), message)
    .requiredOption("--venue <launchpad>", message("option.launchVenue"))
    .requiredOption("--name <text>", message("option.launchName"))
    .requiredOption("--symbol <text>", message("option.launchSymbol"))
    .option("--picture <file>", message("option.launchPicture"))
    .option("--pair <token>", message("option.launchPair"))
    .option("--first-buy <amount>", message("option.launchFirstBuy"))
    .option("--first-buy-usd <dollars>", message("option.launchFirstBuyUsd"))
    .option("--description <text>", message("option.launchDescription"))
    .option("--website <url>", message("option.launchWebsite"))
    .option("--x <url>", message("option.launchX"))
    .option("--telegram <url>", message("option.launchTelegram"))
    .option("--set <name=value>", message("option.launchSet"), addSet, [])
    .addOption(agentOption(message))
    .addOption(new Option("--wallet <id>", message("option.wallet")).argParser(idOf("wallet")))
    .action((flags: OptionValues) =>
      choose({ name: "launch", options: launchFlagsSchema.parse(flags) }),
    );
}
