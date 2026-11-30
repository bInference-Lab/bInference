import { type ChainRef, fitsWordLimits, type Launcher, type LaunchWords } from "@binference/chain";
import { type JsonValue, jsonValueSchema, stableJson } from "@binference/core";
import { z } from "zod";
import type { HostedVenue } from "./hosted-venue.js";
import type { LaunchHost } from "./launch-host.js";
import type { LaunchSetting } from "./launch-settings.schema.js";

/** Where a launchpad takes a launch's picture. */
export type PicturePlace = "upload" | "create_call" | "link";

/** A launchpad the host holds that launches tokens, with its declared contracts. */
export interface HostedLauncher {
  readonly hosted: HostedVenue;
  readonly launcher: Launcher;
}

/** Where a launcher takes its picture: through its pin, into its create call, or as a link. */
export function placeOf(launcher: Launcher): PicturePlace {
  if (launcher.pin !== undefined) {
    return "upload";
  }
  return launcher.pictureBytesFor === undefined ? "link" : "create_call";
}

const pictureBytesSchema = z.int().positive();

// Launchpad code may throw or answer outside its type: no picture fits then.
function pictureBytesOn(
  launchers: ReadonlyMap<string, HostedLauncher>,
  venue: string,
  words: LaunchWords,
): number | undefined {
  const launcher = launchers.get(venue)?.launcher;
  if (launcher?.pictureBytesFor === undefined) {
    return undefined;
  }
  try {
    const bytes = pictureBytesSchema.safeParse(
      launcher.pictureBytesFor(Object.freeze({ ...words })),
    );
    return bytes.success ? bytes.data : 0;
  } catch {
    return 0;
  }
}

const callListSchema = z.array(jsonValueSchema);

// The launch wallet calls a launch with these settings makes, as its launchpad names them (decision
// 0480). An answer that is no list of declared calls, or code that throws, leaves every declared
// call to the ceiling check, which then asks for more, never less.
function launchCallsOn(
  item: HostedLauncher | undefined,
  settings: readonly LaunchSetting[] | undefined,
): readonly JsonValue[] {
  const declared = item?.hosted.roleWalletCalls.launch ?? [];
  const named = item?.launcher.launchCallsFor;
  if (named === undefined || settings === undefined) {
    return declared;
  }
  try {
    const options = Object.fromEntries(settings.map((setting) => [setting.name, setting.value]));
    const answer = callListSchema.safeParse(named(Object.freeze(options)));
    const keys = new Set(answer.success ? answer.data.map((abi) => stableJson(abi)) : []);
    const chosen = declared.filter((abi) => keys.has(stableJson(abi)));
    return answer.success && chosen.length === keys.size ? chosen : declared;
  } catch {
    return declared;
  }
}

/** What the host reads of each launchpad's declaration, with no call to its code but a guarded one. */
export type DeclarationReads = Pick<
  LaunchHost,
  | "fitsWords"
  | "launchOptions"
  | "cardWarnings"
  | "outsideOnlySettings"
  | "picturePlace"
  | "pictureBytesFor"
  | "launchWalletCalls"
  | "launchpadsOn"
  | "refundsRounding"
>;

/** The host's reads of each launchpad's declaration, over the launchpads it holds. */
export function declarationsOf(launchers: ReadonlyMap<string, HostedLauncher>): DeclarationReads {
  const launcherOf = (venue: string) => launchers.get(venue)?.launcher;
  return {
    fitsWords(venue, launch) {
      const launcher = launcherOf(venue);
      const limits = launcher?.wordLimits;
      return launcher !== undefined && (limits === undefined || fitsWordLimits(limits, launch));
    },
    launchOptions: (venue) => launcherOf(venue)?.launchOptions ?? [],
    cardWarnings: (venue) => launcherOf(venue)?.cardWarnings ?? [],
    outsideOnlySettings: (venue) =>
      (launcherOf(venue)?.launchOptions ?? [])
        .filter((option) => option.isOutsideOnly === true)
        .map((option) => option.name),
    picturePlace(venue) {
      const launcher = launcherOf(venue);
      return launcher === undefined ? undefined : placeOf(launcher);
    },
    pictureBytesFor: (venue, words) => pictureBytesOn(launchers, venue, words),
    launchWalletCalls: (venue, settings) => launchCallsOn(launchers.get(venue), settings),
    refundsRounding: (venue, chain) =>
      launchers.get(venue)?.hosted.refundsRounding.has(chain) === true,
    launchpadsOn: (chain: ChainRef) =>
      [...launchers.values()]
        .filter((item) => item.hosted.contracts.has(chain))
        .map((item) => item.hosted.venue.id),
  };
}
