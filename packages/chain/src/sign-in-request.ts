import type { Id } from "@binference/core";
import type { ChainRef } from "./caip/chain-ref.js";

/**
 * One launchpad sign-in to sign (decision 0477): the message a launch wallet signs to log in to
 * a launchpad's API, for the token launch whose upload logs in.
 */
export interface LaunchpadSignInRequest {
  /** The launch wallet that logs in. */
  readonly wallet: Id<"wal">;
  /** The token launch whose upload logs in. */
  readonly intent: Id<"int">;
  /** The launchpad, by its venue id. */
  readonly launchpad: string;
  /** The chain the launchpad runs on, where the wallet's account logs in. */
  readonly chain: ChainRef;
  /** The message, which must fit the launchpad's template on that chain. */
  readonly message: string;
}
