import {
  accountRefParts,
  accountRefSchema,
  type Amount,
  type AssetRef,
  type LaunchOptionValue,
} from "@binference/chain";
import { bpsSchema, decimalStringSchema } from "@binference/core";
import { type LaunchSetting, launchSettingKey } from "../venues/launch-settings.schema.js";
import type { CardLine, CardValue } from "./card-line.js";

/** The picture a launch uploaded, as its card shows it: its format, its size and its digest. */
interface LaunchPicture {
  readonly format: "png" | "jpeg" | "webp";
  /** Its size in KiB, rounded up. */
  readonly kib: number;
  /** The first 16 hex digits of its SHA-256; the terms hash binds the whole digest. */
  readonly digest: string;
  /** The metadata address its create call names. */
  readonly uri: string;
}

/**
 * The picture a launchpad writes into the create call (decision 0279), as its card shows it: its
 * format, its size in bytes and pixels, and its digest.
 */
interface WrittenLaunchPicture {
  readonly format: "png" | "jpeg" | "webp";
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  /** The first 16 hex digits of its SHA-256; the terms hash binds the whole digest. */
  readonly digest: string;
}

/**
 * The owner's photo a launch draft takes (decision 0286), as its draft shows it before any upload:
 * its format, its size and its digest.
 */
interface DraftLaunchPhoto {
  readonly format: "png" | "jpeg" | "webp";
  /** Its size in KiB, rounded up. */
  readonly kib: number;
  /** The first 16 hex digits of its SHA-256. */
  readonly digest: string;
}

/** One web link a launched token shows. */
export interface LaunchLink {
  readonly site: "website" | "x" | "telegram";
  readonly url: string;
}

/**
 * Every setting of a token launch beyond its action line (decision 0235), each from the request
 * or the launch's own quote, which the card's terms hash covers.
 */
export interface LaunchDetails {
  /** The launchpad's name, as the action line names it. */
  readonly venue: string;
  /** The asset the token launches against, which an `amount` setting is an amount of. */
  readonly pair: AssetRef;
  /** The token the create call makes; absent before the launch is built. */
  readonly token?: AssetRef;
  /** The least of the token the first buy accepts; absent with no first buy or no quote. */
  readonly firstBuyMinOut?: Amount;
  /**
   * The owner's dollar value of the first buy, which the caps counted as binference has no USD
   * price for the pair (decision 0478); absent when binference priced it.
   */
  readonly firstBuyOwnerUsdMicros?: bigint;
  /** The launchpad's fee; absent before the launchpad quoted it. */
  readonly fee?: Amount;
  readonly description?: string;
  readonly links: readonly LaunchLink[];
  /**
   * The uploaded picture, the one the create call writes, the owner's photo of a draft, or the
   * upload id of one not read yet; absent for a launchpad that takes its picture as a link
   * setting (decision 0276).
   */
  readonly picture?:
    | LaunchPicture
    | WrittenLaunchPicture
    | DraftLaunchPhoto
    | { readonly upload: string };
  /** The launchpad's own settings, every one with its value, defaults filled. */
  readonly settings: readonly LaunchSetting[];
  /** The settings the launch's request gave, by name, so a card tells them from defaults. */
  readonly given: readonly string[];
}

const text = (value: string): CardValue => ({ type: "text", text: value });
const choice = (value: string): CardValue => ({ type: "choice", choice: value });

const numberOf = (value: LaunchOptionValue): number => (typeof value === "number" ? value : 0);
const wordOf = (value: LaunchOptionValue): string => (typeof value === "string" ? value : "");

// A setting's value as its type shows it: a share as a percent, a flag as yes or no.
const settingValues: {
  readonly [T in LaunchSetting["type"]]: (value: LaunchOptionValue, pair: AssetRef) => CardValue;
} = {
  bps: (value) => ({ type: "percent", bps: bpsSchema.parse(numberOf(value)) }),
  count: (value) => ({ type: "count", count: numberOf(value) }),
  flag: (value) => choice(value === true ? "yes" : "no"),
  choice: (value) => choice(wordOf(value)),
  account: (value) => text(accountRefParts(accountRefSchema.parse(wordOf(value))).address),
  link: (value) => text(wordOf(value)),
  amount: (value, pair) => ({
    type: "amount",
    amount: { asset: pair, base: decimalStringSchema.parse(wordOf(value)) },
  }),
};

// A link setting's line names its value `link`, which a card shows whole, up to 512 characters
// (decision 0276); an account setting's `address`, which a card shows whole, since it receives
// money the launch sends; every other setting's, `value`.
const argumentOf = (type: LaunchSetting["type"]): string => {
  if (type === "link") {
    return "link";
  }
  return type === "account" ? "address" : "value";
};

const count = (value: number): CardValue => ({ type: "count", count: value });

function writtenPictureLine(picture: WrittenLaunchPicture): CardLine {
  const { format, bytes, width, height, digest } = picture;
  return {
    key: "card.launch.writtenPicture",
    values: {
      format: choice(format),
      bytes: count(bytes),
      width: count(width),
      height: count(height),
      digest: text(digest),
    },
  };
}

function pictureLine(picture: NonNullable<LaunchDetails["picture"]>): CardLine {
  if ("upload" in picture) {
    return { key: "card.launch.upload", values: { upload: text(picture.upload) } };
  }
  if ("width" in picture) {
    return writtenPictureLine(picture);
  }
  if (!("uri" in picture)) {
    const { format, kib, digest } = picture;
    return {
      key: "card.launch.photo",
      values: { format: choice(format), kib: count(kib), digest: text(digest) },
    };
  }
  const { format, kib, digest, uri } = picture;
  return {
    key: "card.launch.picture",
    values: {
      format: choice(format),
      kib: count(kib),
      digest: text(digest),
      uri: text(uri),
    },
  };
}

// A percent the launchpad filled in as 0 tells the owner nothing they chose, such as a plain
// token's shares of a tax it has none of, or a taxed token's shares left out (decision 0482); one
// the request gave, or a launchpad worked out above 0, is a line.
function isShown(setting: LaunchSetting, given: readonly string[]): boolean {
  return setting.type !== "bps" || setting.value !== 0 || given.includes(setting.name);
}

function optional<T>(value: T | undefined, draw: (value: T) => CardLine): readonly CardLine[] {
  return value === undefined ? [] : [draw(value)];
}

/**
 * The lines a token launch's card shows under its action line (spec 4, section 3.3): the token it
 * makes, the first buy's minimum, the owner's dollar value of it when the caps counted that, the
 * launch fee, the description, each link, the picture when
 * the launchpad takes one, uploaded or written into the create call, each launchpad setting but a
 * percent at 0 its request left out (decision 0482), and, once the picture is uploaded, that it is
 * public already.
 */
export function launchDetailLines(details: LaunchDetails): readonly CardLine[] {
  const { picture } = details;
  return [
    ...optional(details.token, (token) => ({
      key: "card.launch.token",
      values: { token: { type: "asset", asset: token } },
    })),
    ...optional(details.firstBuyMinOut, (minOut) => ({
      key: "card.launch.firstBuyMin",
      values: { minOut: { type: "amount", amount: minOut } },
    })),
    ...optional(details.firstBuyOwnerUsdMicros, (usdMicros) => ({
      key: "card.launch.ownerValue",
      values: { usd: { type: "usd", usdMicros }, pair: { type: "asset", asset: details.pair } },
    })),
    ...optional(details.fee, (fee) => ({
      key: "card.launch.fee",
      values: { fee: { type: "amount", amount: fee } },
    })),
    ...optional(details.description, (description) => ({
      key: "card.launch.description",
      values: { description: text(description) },
    })),
    ...details.links.map((link): CardLine => ({
      key: "card.launch.link",
      values: { site: choice(link.site), url: text(link.url) },
    })),
    ...optional(picture, pictureLine),
    ...details.settings
      .filter((setting) => isShown(setting, details.given))
      .map((setting): CardLine => ({
        key: launchSettingKey(setting.name),
        values: {
          [argumentOf(setting.type)]:
            setting.label === undefined
              ? settingValues[setting.type](setting.value, details.pair)
              : text(setting.label),
        },
      })),
    ...(picture !== undefined && "uri" in picture
      ? [{ key: "card.launch.pinned", values: { venue: text(details.venue) } } as const]
      : []),
  ];
}
