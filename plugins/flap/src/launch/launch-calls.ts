import type { JsonValue, LaunchOptionValue } from "@binference/plugin-sdk";
import { newTokenFunctionJson } from "../portal/launch-call.js";
import { lockSaltFunctionJson } from "../portal/lock-call.js";
import { newPlainTokenFunctionJson } from "../portal/plain-launch-call.js";
import { isSaltLocked } from "./launch-settings.js";

/**
 * The Portal calls only a launch wallet makes that a launch with these settings makes (decision
 * 0480): `newTokenV6` for a taxed token, `newTokenV7` for a plain one, and `lockSalt` only when the
 * launch locks its salt. A launch wallet whose ceiling holds `newTokenV6` alone, as one written
 * before plain tokens and salt locks, launches a taxed token with no change to it.
 */
export function flapLaunchCallsFor(
  options: Readonly<Record<string, LaunchOptionValue>>,
): readonly JsonValue[] {
  const create =
    options["tokenKind"] === "plain" ? newPlainTokenFunctionJson : newTokenFunctionJson;
  return isSaltLocked(options) ? [lockSaltFunctionJson, create] : [create];
}
