import { signInMostBytes } from "@binference/chain/sign-in";
import type { CeilingView, WalletView } from "@binference/protocol";
import { signInsOn } from "../compose/self-hosted-sign-ins.js";
import type { CheckFinding } from "./check-finding.js";
import type { EngineReader } from "./engine-reach.js";

const check = "wallets.launch_sign_ins";

/** An agent's launch wallet and its ceiling as `ceiling/get` read it back from custody. */
export interface LaunchCeiling {
  readonly wallet: WalletView;
  readonly ceiling: CeilingView;
}

// The launchpads whose sign-in the ceiling lacks on its chains, against the templates the registry
// holds there, each held only as one rule with its prefix and its most bytes (decision 0477).
function lackedOf(ceiling: CeilingView): readonly string[] {
  const held = ceiling.signIns ?? [];
  return signInsOn(ceiling.chains)
    .filter(
      (template) =>
        !held.some(
          (signIn) =>
            signIn.chain === template.chain &&
            signIn.venue === template.venue &&
            signIn.prefix === template.prefix &&
            signIn.mostBytes === BigInt(signInMostBytes(template)),
        ),
    )
    .map((template) => template.venue);
}

/**
 * `wallets.launch_sign_ins` from the agents' launch wallets and their ceilings (decision 0477): a
 * warning naming each launch wallet whose ceiling lacks the sign-in a launchpad this binference
 * runs needs, such as four.meme's on a wallet made before the rule, with the owner key's fix,
 * since custody refuses that sign-in and each launch on the launchpad ends before its card.
 * Without the ceilings to read (`undefined`), the check is skipped.
 */
export function launchSignInsOf(ceilings: readonly LaunchCeiling[] | undefined): CheckFinding {
  if (ceilings === undefined) {
    return { check, level: "skip" };
  }
  const lacking = ceilings.flatMap(({ wallet, ceiling }) => {
    const venues = lackedOf(ceiling);
    return venues.length === 0 ? [] : [{ wallet, venues }];
  });
  if (lacking.length === 0) {
    return { check, level: "ok" };
  }
  const named = lacking.map(
    ({ wallet, venues }) => `${wallet.wallet} (${wallet.address}): ${venues.join(", ")}`,
  );
  return {
    check,
    level: "warn",
    message: {
      key: "check.launchSignIns",
      values: { count: lacking.length, wallets: named.join("; ") },
    },
    details: {
      wallets: lacking.map(({ wallet }) => wallet.wallet),
      venues: lacking.map(({ venues }) => Array.from(venues)),
    },
  };
}

/**
 * The ceiling of each agent's live launch wallet among `wallets`, read through the engine; none
 * when no engine answered the wallets or a read fails.
 */
export async function launchCeilingsOf(
  client: EngineReader,
  wallets: readonly WalletView[] | undefined,
  signal: AbortSignal,
): Promise<readonly LaunchCeiling[] | undefined> {
  if (wallets === undefined) {
    return undefined;
  }
  const launch = wallets.filter(
    (wallet) =>
      wallet.role === "launch" && wallet.extra !== true && wallet.archivedAt === undefined,
  );
  try {
    return await Promise.all(
      launch.map(async (wallet) => ({
        wallet,
        ceiling: await client.call("ceiling/get", { wallet: wallet.wallet }, { signal }),
      })),
    );
  } catch {
    return undefined;
  }
}
