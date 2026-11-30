import { type ProtocolId, protocolIdSchema } from "@binference/protocol";
import { z } from "zod";
import type { AgentFlags } from "./cli-flags.schema.js";

/**
 * What `launch` takes: the launchpad, the token's name and symbol, its picture file, the pair and
 * the first buy, the owner's dollar value of that first buy (decision 0478), the words and links,
 * and each launchpad setting as `--set name=value`, each as typed.
 */
export interface LaunchFlags extends AgentFlags {
  readonly wallet?: ProtocolId<"wallet">;
  readonly venue: string;
  readonly name: string;
  readonly symbol: string;
  /** The picture's file; none for a launchpad that takes its picture as a link setting. */
  readonly picture?: string;
  /** A symbol the registry lists, or an address; the chain's coin when left out. */
  readonly pair?: string;
  /** The first buy, an amount of the pair such as `0.1`; none when left out. */
  readonly firstBuy?: string;
  /** The owner's dollar value of the first buy, such as `250`. */
  readonly firstBuyUsd?: string;
  readonly description?: string;
  readonly website?: string;
  readonly x?: string;
  readonly telegram?: string;
  /** Each `--set name=value`, in the order given. */
  readonly sets: readonly string[];
}

const text = z.string().min(1).max(1_000);

/** Parses the options commander read for `launch`. */
export const launchFlagsSchema: z.ZodType<LaunchFlags> = z
  .object({
    json: z.boolean().default(false),
    yes: z.boolean().default(false),
    agent: protocolIdSchema("agent").exactOptional(),
    wallet: protocolIdSchema("wallet").exactOptional(),
    venue: z.string().min(1).max(64),
    name: z.string().min(1).max(64),
    symbol: z.string().min(1).max(16),
    picture: text.exactOptional(),
    pair: text.exactOptional(),
    firstBuy: text.exactOptional(),
    firstBuyUsd: text.exactOptional(),
    description: text.exactOptional(),
    website: text.exactOptional(),
    x: text.exactOptional(),
    telegram: text.exactOptional(),
    set: z.array(z.string()).default([]),
  })
  .transform(({ set, ...flags }) => ({ ...flags, sets: set }));
