import { assetRefSchema } from "@binference/chain";
import { describe, expect, it } from "vitest";
import { createFormatter } from "../format/create-formatter.js";
import { writeNotice, writeNoticePieces } from "./write-notice.js";

const formatter = createFormatter({ locale: "en", timeZone: "UTC" });
const pepe = assetRefSchema.parse("fake:1/erc20:0x6982508145454Ce325dDbE47a25d4ec3d2311933");
const lowGas = {
  key: "notice.lowGas",
  values: { wallet: "Main" },
  amounts: { balance: { asset: pepe, base: 15n * 10n ** 17n } },
};

describe("a notice as every surface writes it", () => {
  it("writes an amount by the info the surface finds for its token", () => {
    const info = { symbol: "PEPE", name: "Pepe", decimals: 18, verified: true };
    const text = writeNotice(lowGas, { formatter, assetInfo: () => info });
    expect(text).toBe("⚠️ Main has 1.5 PEPE left for network fees. Add BNB.");
  });

  it("writes an amount of a token nothing knows in base units, with its short address", () => {
    const text = writeNotice(lowGas, { formatter, assetInfo: () => undefined });
    expect(text).toContain("1500000000000000000 0x6982…1933");
  });

  it.each([
    ["flap", "Flap", "en"],
    ["fourmeme", "four.meme", "en"],
    ["geniusfun", "Genius.fun", "zh"],
    ["brew", "Brew", "zh"],
    ["pad", "pad", "en"],
  ] as const)("names the launchpad %s as people know it, %s", (venue, name, locale) => {
    const notice = {
      key: "notice.launchNotSigned",
      values: { symbol: "MCAT", venue, cause: "stopped", private: "yes" },
    };
    const written = createFormatter({ locale, timeZone: "UTC" });
    const text = writeNotice(notice, { formatter: written, assetInfo: () => undefined });
    expect(text).toContain(` ${name} `);
  });

  it("puts each message that follows the notice on a line of its own", () => {
    const alert = {
      key: "notice.alertWallet",
      values: { wallet: "Whale", side: "sell", amount: "2M PEPE", share: "40%", value: "$22.10" },
      after: [{ key: "alert.woke", values: { agent: "main" } }],
    };
    const lines = writeNotice(alert, { formatter, assetInfo: () => undefined }).split("\n");
    expect(lines).toStrictEqual([
      "Whale sold 2M PEPE, 40% of its holding, for $22.10",
      "main is looking into it.",
    ]);
  });

  it("writes each line as pieces, the message's words apart from its values", () => {
    const info = { symbol: "PEPE", name: "Pepe", decimals: 18, verified: true };
    const rescue = {
      key: "notice.rescueAddress",
      values: { address: "0x9F3c…41aB" },
      times: { when: Date.UTC(2026, 9, 11, 9, 30) },
      after: [{ key: "alert.woke", values: { agent: "main" } }],
    };
    const lines = writeNoticePieces(rescue, { formatter, assetInfo: () => info });
    expect(lines).toStrictEqual([
      [
        { kind: "words", text: "⚠️ Rescue address changes to " },
        { kind: "value", name: "address", text: "0x9F3c…41aB" },
        { kind: "words", text: " at " },
        { kind: "value", name: "when", text: "Oct 11, 2026, 09:30:00" },
        { kind: "words", text: ". Not you? Cancel now." },
      ],
      [
        { kind: "value", name: "agent", text: "main" },
        { kind: "words", text: " is looking into it." },
      ],
    ]);
    const joined = lines.map((pieces) => pieces.map((piece) => piece.text).join("")).join("\n");
    expect(joined).toBe(writeNotice(rescue, { formatter, assetInfo: () => info }));
  });

  it("hands a part in as one value, written whole in the owner's language", () => {
    const fill = {
      key: "notice.fill",
      values: { mode: "live" },
      parts: {
        orderKind: { key: "order.kind", values: { kind: "limit" } },
        result: {
          key: "fill.buy",
          values: { spent: "$1.00", price: "$0.01" },
          amounts: { amount: lowGas.amounts.balance },
        },
      },
    };
    const [line] = writeNoticePieces(fill, { formatter, assetInfo: () => undefined });
    expect(
      line?.filter((piece) => piece.kind === "value").map((piece) => piece.name),
    ).toStrictEqual(["orderKind", "result"]);
  });

  it("holds the keys a restart applies apart, also for a config notice stored before it named them", () => {
    const values = { changed: "a, `b`", afterRestart: "`b`", proxy: "none" };
    const stored = { key: "notice.configChanged", values };
    const now = { key: "notice.configChanged", values: { ...values, restartKeys: "`b`" } };
    const writing = { formatter, assetInfo: () => undefined };
    const text =
      "Settings changed in config.json5: a, `b`. These apply after binference restarts: `b`. The rest apply now.";
    expect([writeNotice(stored, writing), writeNotice(now, writing)]).toStrictEqual([text, text]);
    const [line] = writeNoticePieces(now, writing);
    expect(line?.filter((piece) => piece.kind === "value")).toStrictEqual([
      { kind: "value", name: "changed", text: "a, `b`" },
      { kind: "value", name: "restartKeys", text: "`b`" },
    ]);
  });
});
