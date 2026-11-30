import { chainRefSchema, type LaunchOption } from "@binference/chain";
import { describe, expect, it } from "vitest";
import { testChains } from "../operations/test-engine.js";
import {
  launchSettingsOf,
  launchSettingsProblem,
  quotedSettingOf,
} from "./launch-settings.schema.js";

const chain = (() => {
  const found = testChains().get(chainRefSchema.parse("fake:1"));
  if (!found.ok) {
    throw new Error("The fake chain is missing.");
  }
  return found.value;
})();

const settings: readonly LaunchOption[] = [
  { name: "taxBps", type: "bps", max: 1000, default: 0 },
  { name: "taxRecipient", type: "account" },
  { name: "buyback", type: "flag", default: false },
];

const start: LaunchOption = { name: "startMarketCap", type: "amount", isOptional: true };

describe("a launch's optional and amount settings", () => {
  it("leaves out an optional setting the request leaves out, and takes one it gives", () => {
    expect(launchSettingsOf([start], {}, chain)).toStrictEqual({ ok: true, value: [] });
    expect(launchSettingsOf([start], { startMarketCap: "8000" }, chain)).toStrictEqual({
      ok: true,
      value: [{ name: "startMarketCap", type: "amount", value: "8000" }],
    });
  });

  it("keeps the label a launchpad gives a choice word, as the card shows it", () => {
    const paid: LaunchOption = {
      name: "dividendToken",
      type: "choice",
      choices: ["self", "usdt"],
      choiceLabels: { usdt: "USDT" },
      isOptional: true,
    };
    const settingsOf = (word: string) => launchSettingsOf([paid], { dividendToken: word }, chain);
    expect([settingsOf("usdt"), settingsOf("self")]).toStrictEqual([
      {
        ok: true,
        value: [{ name: "dividendToken", type: "choice", value: "usdt", label: "USDT" }],
      },
      { ok: true, value: [{ name: "dividendToken", type: "choice", value: "self" }] },
    ]);
  });

  it.each([["0"], ["08"], ["1.5"], ["-1"], [8]])("refuses the amount %s", (value) => {
    expect(launchSettingsOf([start], { startMarketCap: value }, chain)).toStrictEqual({
      ok: false,
      error: "bad_settings",
    });
  });

  it("takes a quoted value of an optional setting only, fit to it", () => {
    expect(quotedSettingOf(start, "5000", chain)).toStrictEqual({
      name: "startMarketCap",
      type: "amount",
      value: "5000",
    });
    expect(quotedSettingOf(start, "0", chain)).toBeUndefined();
    expect(quotedSettingOf({ name: "taxRecipient", type: "account" }, "0x0000000c", chain)).toBe(
      undefined,
    );
  });
});

describe("a launch's launchpad settings", () => {
  it("fills each default, in the declared order, and writes an account canonically", () => {
    const given = { buyback: true, taxRecipient: "0x0000000C" };
    expect(launchSettingsOf(settings, given, chain)).toStrictEqual({
      ok: true,
      value: [
        { name: "taxBps", type: "bps", value: 0 },
        { name: "taxRecipient", type: "account", value: "fake:1:0x0000000c" },
        { name: "buyback", type: "flag", value: true },
      ],
    });
  });

  it("takes a choice among its words and a count within its bounds", () => {
    const options: readonly LaunchOption[] = [
      { name: "feeTier", type: "choice", choices: ["low", "high"] },
      { name: "supply", type: "count", min: 1, max: 10 },
    ];
    expect(launchSettingsOf(options, { feeTier: "high", supply: 10 }, chain)).toMatchObject({
      ok: true,
    });
    expect(launchSettingsOf(options, { feeTier: "mid", supply: 10 }, chain)).toMatchObject({
      ok: false,
    });
    expect(launchSettingsOf(options, { feeTier: "low", supply: 0 }, chain)).toMatchObject({
      ok: false,
    });
  });

  it.each<[string, Readonly<Record<string, unknown>>]>([
    ["a setting it does not declare", { taxRecipient: "0x0000000c", colour: "red" }],
    ["a share above its most", { taxRecipient: "0x0000000c", taxBps: 1001 }],
    ["a share that is no whole number", { taxRecipient: "0x0000000c", taxBps: 1.5 }],
    ["a flag that is a word", { taxRecipient: "0x0000000c", buyback: "yes" }],
    ["an account that is no address", { taxRecipient: "nobody" }],
    ["a setting with no default left out", {}],
  ])("refuses %s", (_case, given) => {
    expect(launchSettingsOf(settings, given, chain)).toStrictEqual({
      ok: false,
      error: "bad_settings",
    });
  });

  it("holds a share with no bounds to 0 to 10,000 and a count with none to 0 and up", () => {
    const open: readonly LaunchOption[] = [
      { name: "taxBps", type: "bps" },
      { name: "supply", type: "count" },
    ];
    const take = (taxBps: number, supply: number) =>
      launchSettingsOf(open, { taxBps, supply }, chain).ok;

    expect([take(0, 0), take(10_000, 9_007_199_254_740_991)]).toStrictEqual([true, true]);
    expect([take(-1, 0), take(10_001, 0), take(0, -1)]).toStrictEqual([false, false, false]);
  });

  it("takes no settings when the launchpad declares none", () => {
    expect(launchSettingsOf([], undefined, chain)).toStrictEqual({ ok: true, value: [] });
  });
});

describe("a launchpad's settings as the engine hosts them", () => {
  it("hosts settings whose card lines exist in every language", () => {
    expect(launchSettingsProblem(settings, chain)).toBeUndefined();
  });

  it.each<[string, LaunchOption]>([
    ["a setting with no card line", { name: "mystery", type: "flag" }],
    ["a default outside its bounds", { name: "taxBps", type: "bps", max: 10, default: 50 }],
  ])("refuses %s", (_case, option) => {
    expect(launchSettingsProblem([option], chain)).toEqual(expect.any(String));
  });
});

describe("a picture link setting", () => {
  const link: readonly LaunchOption[] = [{ name: "pictureLink", type: "link" }];
  const valueOf = (pictureLink: string) => launchSettingsOf(link, { pictureLink }, chain);

  it.each([
    ["an IPFS address", "ipfs://bafkreig7wwicvvvzrbrcgs62ybg7yc7f7ay6s6yhsgpxcxvan5owbcfefm"],
    ["an HTTPS address of 512 bytes", `https://pictures.example/${"a".repeat(487)}`],
  ])("takes %s", (_case, pictureLink) => {
    expect(valueOf(pictureLink)).toStrictEqual({
      ok: true,
      value: [{ name: "pictureLink", type: "link", value: pictureLink }],
    });
  });

  it.each([
    ["an http link", "http://pictures.example/cat.png"],
    ["another scheme", "data:image/png;base64,iVBORw0KGgo="],
    ["a scheme in capitals", "HTTPS://pictures.example/cat.png"],
    ["a scheme with nothing after it", "ipfs://"],
    ["a control character", "https://pictures.example/cat\u0007.png"],
    ["a line break", "https://pictures.example/\ncat.png"],
    ["a space", "https://pictures.example/a cat.png"],
    ["a trailing space", "https://pictures.example/cat.png "],
    ["a non-breaking space", "https://pictures.example/a\u00a0cat.png"],
    ["an ideographic space", "https://pictures.example/a\u3000cat.png"],
    ["a zero-width space", "https://pictures.example/a\u200bcat.png"],
    ["a right-to-left override", "https://pictures.example/a\u202ecat.png"],
    ["a lone surrogate", "https://pictures.example/a\ud800cat.png"],
    ["over 512 bytes", `https://pictures.example/${"a".repeat(488)}`],
  ])("refuses %s", (_case, pictureLink) => {
    expect(valueOf(pictureLink)).toStrictEqual({ ok: false, error: "bad_settings" });
  });
});
