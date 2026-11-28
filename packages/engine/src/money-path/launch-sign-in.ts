import type { ChainRef, Signer } from "@binference/chain";
import { err, type Id } from "@binference/core";
import type { StoredIntents } from "../intents/create-stored-intents.js";
import type { CustodySignIn } from "../venues/launch-sign-in-gate.js";

/** The one launch a sign-in is bound to: its intent, its launch wallet, its launchpad and chain. */
export interface SignInBinding {
  readonly intent: Id<"int">;
  readonly wallet: Id<"wal">;
  readonly launchpad: string;
  readonly chain: ChainRef;
}

/**
 * The sign-in a token launch's upload may use (decision 0477), through custody's
 * `signLaunchpadSignIn`: for that launch alone, from its launch wallet, to its launchpad. Before
 * each signature it reads the launch again: one that is no longer a live token launch from that
 * wallet still `checked`, its upload under way, signs nothing, and a refusal of custody is
 * `refused`, or `unsupported` from a custodian that signs no sign-in. A fault rejects.
 */
export function launchSignInFor(
  options: {
    readonly custody: Pick<Signer, "signLaunchpadSignIn">;
    readonly stored: Pick<StoredIntents, "snapshot">;
  },
  bound: SignInBinding,
): CustodySignIn {
  return async (message, { signal }) => {
    const now = await options.stored.snapshot(bound.intent, { signal });
    const record = now?.record;
    const isUploading =
      record?.state === "checked" &&
      record.kind === "launchToken" &&
      !record.isPaper &&
      record.walletId === bound.wallet;
    if (!isUploading) {
      return err("refused");
    }
    const signed = await options.custody.signLaunchpadSignIn({ ...bound, message }, { signal });
    if (signed.ok) {
      return signed;
    }
    return err(signed.error === "unsupported" ? "unsupported" : "refused");
  };
}
