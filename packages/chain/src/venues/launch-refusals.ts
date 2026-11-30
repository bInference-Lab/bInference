/**
 * Why a launchpad cannot quote a launch now, each a step the owner can take (decision 0284):
 * `no_route`, it does not launch on the chain or against the pair; `launch_paused`, it has paused
 * new launches; `start_unpriced`, it would work out the starting market cap from the pair's USD
 * price, which binference lacks; `start_unreachable`, no starting price it can set fits the
 * starting market cap; `dry_run_failed`, the launch's own steps failed when run unsent at the
 * latest block; `pair_closed`, its API does not open launches against the pair now, though its
 * contracts could; `upload_region` and `upload_busy`, its API refused this machine or its region,
 * or answered too many requests from here, as the quote read it (decision 0477).
 */
export const launchQuoteFailures = [
  "no_route",
  "launch_paused",
  "start_unpriced",
  "start_unreachable",
  "dry_run_failed",
  "pair_closed",
  "upload_region",
  "upload_busy",
] as const;

/** Why a launchpad cannot quote a launch now. */
export type LaunchQuoteFailure = (typeof launchQuoteFailures)[number];

/**
 * Why a launchpad does not take a launch's settings together, each a step the owner can take
 * (decision 0284): `recipient_needed`, the settings leave its fees to a fee recipient the launch
 * does not name; `recipient_unused`, they send its fees elsewhere, so a fee recipient the launch
 * names would never be paid; `tax_rate`, a tax rate the launchpad does not offer, or one side of
 * a tax without the other; `tax_shares`, a tax whose shares do not add up to the whole of it, or
 * shares with no tax; `dividend_minimum`, a holders' dividend minimum of a form the launchpad does
 * not take, or one with no dividend share (decision 0477).
 */
export const launchSettingsRefusals = [
  "recipient_needed",
  "recipient_unused",
  "tax_rate",
  "tax_shares",
  "dividend_minimum",
] as const;

/** Why a launchpad does not take a launch's settings together. */
export type LaunchSettingsRefusal = (typeof launchSettingsRefusals)[number];

/**
 * Why a launchpad's API refused a launch's upload, each a step the owner can take (decision
 * 0477): `upload_region`, it refuses requests from this machine or its region; `upload_busy`, it
 * took too many launches from here in the last few minutes; `upload_picture`, it refused the picture;
 * `upload_pair_closed`, it no longer opens launches against the pair; `upload_settings`, it
 * refused a setting, such as the tax's split or the dividend minimum; `upload_words`, it refused
 * the name, the symbol, the description or a link. A refusal it names in words no list holds is a
 * fault with its words, never one of these.
 */
export const launchUploadRefusals = [
  "upload_region",
  "upload_busy",
  "upload_picture",
  "upload_pair_closed",
  "upload_settings",
  "upload_words",
] as const;

/** Why a launchpad's API refused a launch's upload. */
export type LaunchUploadRefusal = (typeof launchUploadRefusals)[number];

/** A launchpad's answer to an upload its API refused, with why (decision 0477). */
export interface LaunchUploadRefused {
  readonly refused: LaunchUploadRefusal;
}

/**
 * Why a launchpad does not build a launch it uploaded, each a step the owner can take (decision
 * 0479): `raise_moved`, its API signed the create call at a raise that moved from the one the
 * quote read, more than 5% or so far that the first buy gets less than the card's least.
 */
export const launchBuildRefusals = ["raise_moved"] as const;

/** Why a launchpad does not build a launch it uploaded. */
export type LaunchBuildRefusal = (typeof launchBuildRefusals)[number];

/** A launchpad's answer to a build it refused, with why (decision 0479). */
export interface LaunchBuildRefused {
  readonly refused: LaunchBuildRefusal;
}
