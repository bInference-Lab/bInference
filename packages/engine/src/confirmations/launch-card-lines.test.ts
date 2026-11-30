import { assetRefSchema } from "@binference/chain";
import { cardLineText, createFormatter } from "@binference/i18n";
import { describe, expect, it } from "vitest";
import type { LaunchSetting } from "../venues/launch-settings.schema.js";
import { launchDetailLines } from "./launch-card-lines.js";

const recipient = "0x00000000000000000000000000000000000000AA";
const bnb = assetRefSchema.parse("eip155:56/slip44:714");
const formatter = createFormatter({ locale: "en", timeZone: "UTC" });
const display = { formatter, assets: {} };

// A Flap launch's token kind and shares, and the keys of the lines its card draws from them.
const share = (name: string, value: number) => ({ name, type: "bps" as const, value });
const kind = (value: string) => ({ name: "tokenKind", type: "choice" as const, value });
const shares = (burn: number, dividend: number) => [
  share("burnShareBps", burn),
  share("dividendShareBps", dividend),
  share("liquidityShareBps", 0),
];
const keysOf = (settings: readonly LaunchSetting[], given: readonly string[]) =>
  launchDetailLines({ venue: "flap", pair: bnb, links: [], settings, given }).map(
    (line) => line.key,
  );

describe("a token launch's setting lines", () => {
  it("shows an account setting's address whole, since the launch pays it", () => {
    const lines = launchDetailLines({
      venue: "flap",
      pair: bnb,
      links: [],
      given: [],
      settings: [{ name: "taxRecipient", type: "account", value: `eip155:56:${recipient}` }],
    });
    expect(lines.map((line) => cardLineText(line, display))).toStrictEqual([
      `The tax left after any burned, dividend and liquidity share goes to ${recipient}`,
    ]);
  });

  it("shows a choice by its label, and a word with none through its own words", () => {
    const lines = launchDetailLines({
      venue: "flap",
      pair: bnb,
      links: [],
      given: [],
      settings: [
        { name: "dividendToken", type: "choice", value: "usdt", label: "USDT" },
        { name: "dividendToken", type: "choice", value: "self" },
      ],
    });
    expect(lines.map((line) => cardLineText(line, display))).toStrictEqual([
      "Dividends paid in USDT",
      "Dividends paid in the new token itself",
    ]);
  });

  it("leaves out a percent at 0 the request left out, and shows one it gave or above 0", () => {
    expect(keysOf([kind("plain"), ...shares(0, 0)], ["tokenKind"])).toStrictEqual([
      "launch.option.tokenKind",
    ]);
    expect(keysOf([kind("taxed"), ...shares(0, 3_000)], ["burnShareBps"])).toStrictEqual([
      "launch.option.tokenKind",
      "launch.option.burnShareBps",
      "launch.option.dividendShareBps",
    ]);
  });

  it("shows an amount setting as an amount of the pair", () => {
    const lines = launchDetailLines({
      venue: "brew",
      pair: bnb,
      links: [],
      given: [],
      settings: [{ name: "taxBps", type: "amount", value: "8000000000000000000" }],
    });
    expect(lines).toStrictEqual([
      {
        key: "launch.option.taxBps",
        values: { value: { type: "amount", amount: { asset: bnb, base: 8n * 10n ** 18n } } },
      },
    ]);
  });

  it("names the launchpad whose storage holds the picture as people know it", () => {
    const lines = launchDetailLines({
      venue: "fourmeme",
      pair: bnb,
      links: [],
      given: [],
      settings: [],
      picture: { format: "png", kib: 12, digest: "abcd", uri: "ipfs://cid" },
    });
    expect(lines.map((line) => cardLineText(line, display))).toContain(
      "⚠️ The picture and words are already public on four.meme's storage, and stay public if you cancel",
    );
  });

  it("names a picture by its upload until it is read, and says nothing is public yet", () => {
    const lines = launchDetailLines({
      venue: "flap",
      pair: bnb,
      links: [],
      given: [],
      picture: { upload: "upl_abc" },
      settings: [],
    });
    expect(lines).toStrictEqual([
      { key: "card.launch.upload", values: { upload: { type: "text", text: "upl_abc" } } },
    ]);
  });
});
