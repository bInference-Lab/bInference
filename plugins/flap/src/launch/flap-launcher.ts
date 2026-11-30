import type { UploadingLauncher } from "@binference/plugin-sdk";
import { buildLaunch } from "./build-launch.js";
import { decodeLaunch, decodeLaunchLock } from "./decode-launch.js";
import { flapLaunchCallsFor } from "./launch-calls.js";
import type { LaunchParts } from "./launch-parts.js";
import { flapLaunchOptionsOf, flapOptionsRefusal } from "./launch-settings.js";
import { pinLaunch, pinStatusOf } from "./pin-launch.js";
import { quoteLaunch } from "./quote-launch.js";

/**
 * Flap's launcher (decisions 0271 and 0480): taxed tokens through the Portal's `newTokenV6` and
 * plain ones through `newTokenV7`, with their first buy in the create call, which takes no minimum
 * for it (decision 0270), each with every setting the Portal opens but a vault, and a lock of the
 * salt first when the launch asks, naming only the calls each launch makes. It quotes from the
 * Portal and a dry run of its steps, uploads the words and picture through Flap's own API, reads
 * the pin from Flap's pin status API, and never reads an IPFS gateway.
 */
export function createFlapLauncher(parts: LaunchParts): UploadingLauncher {
  return {
    launchOptions: flapLaunchOptionsOf(parts.dividendWords, parts.dividendLabels),
    noFirstBuyMin: true,
    checkOptions: flapOptionsRefusal,
    launchCallsFor: flapLaunchCallsFor,
    quoteLaunch: async (terms, { signal }) => quoteLaunch(terms, parts, signal),
    pin: async (request, { signal }) => pinLaunch(request, parts, signal),
    pinStatus: async (pin, { signal }) => pinStatusOf(pin, parts, signal),
    buildLaunch: async (request, { signal }) => buildLaunch(request, parts, signal),
    decodeLaunch: (draft) => decodeLaunch(draft, parts),
    decodeLaunchLock: (draft) => decodeLaunchLock(draft, parts),
    lockSetting: "saltLock",
  };
}
