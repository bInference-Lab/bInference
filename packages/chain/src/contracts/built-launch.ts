import type { LaunchBuildRefused } from "../venues/launch-refusals.js";
import type { LaunchBuild } from "../venues/launch-terms.js";

/** The launch a launcher built, so a test reads it without a conditional; a refusal throws. */
export function builtLaunchOf(answer: LaunchBuild | LaunchBuildRefused): LaunchBuild {
  if ("refused" in answer) {
    throw new Error(`Expected a build, got ${answer.refused}.`);
  }
  return answer;
}
