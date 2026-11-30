import type { UploadingLauncher } from "@binference/plugin-sdk";
import { buildLaunch } from "./build-launch.js";
import { decodeLaunch } from "./decode-launch.js";
import type { LaunchParts } from "./launch-parts.js";
import { checkFourmemeOptions, fourmemeLaunchOptions } from "./launch-settings.js";
import { pinLaunch, pinStatusOf } from "./pin-launch.js";
import { quoteLaunch } from "./quote-launch.js";

// The upload's four requests and the config read took 2.6 s at most on 2026-11-28 (0.3 to 0.4 s
// each, the config 1.2 s); 20 s leaves room for a slow answer of each (decision 0479).
const uploadTimeoutMs = 20_000;

/**
 * four.meme's launcher (decision 0477): plain and TaxToken9 tokens through TokenManager2's
 * `createToken`, with their first buy in the create call, which takes no minimum for it (decision
 * 0270). It quotes from four.meme's public config and TokenManager2's fees; its upload logs the
 * launch wallet in with the one sign-in the host gives and has four.meme's API sign the create
 * call, which lapses 90 seconds later, so every card warns of it (decision 0479); its build runs
 * that call unsent to name the token it makes.
 */
export function createFourmemeLauncher(parts: LaunchParts): UploadingLauncher {
  return {
    launchOptions: fourmemeLaunchOptions,
    noFirstBuyMin: true,
    checkOptions: checkFourmemeOptions,
    uploadTimeoutMs,
    cardWarnings: ["signatureLapses"],
    quoteLaunch: async (terms, options) => quoteLaunch(terms, parts, options),
    pin: async (request, options) => pinLaunch(request, parts, options),
    pinStatus: async (pin, { signal }) => pinStatusOf(pin, signal),
    buildLaunch: async (request, { signal }) => buildLaunch(request, parts, signal),
    decodeLaunch: (draft) => decodeLaunch(draft, parts),
  };
}
