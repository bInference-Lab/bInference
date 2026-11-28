import { type ChainRef, chainRefSchema } from "@binference/chain";
import type { ChainSignIn, SignInTemplate } from "@binference/chain/sign-in";
import { bsc, bscLaunchSignIns } from "@binference/chains";

/**
 * The sign-in templates of the launchpads whose API needs the launch wallet to log in, on each
 * chain this binference serves, as the registry names them (decision 0477).
 */
export function selfHostedSignIns(): ReadonlyMap<ChainRef, readonly SignInTemplate[]> {
  return new Map([[chainRefSchema.parse(bsc.id), bscLaunchSignIns]]);
}

/** The templates of the chains given, each with its chain, as the signer's settings carry them. */
export function signInsOn(chains: readonly ChainRef[]): readonly ChainSignIn[] {
  const templates = selfHostedSignIns();
  return chains.flatMap((chain) =>
    (templates.get(chain) ?? []).map((template) => Object.assign({ chain }, template)),
  );
}
