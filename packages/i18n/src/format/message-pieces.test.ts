import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createFormatter } from "./create-formatter.js";
import type { MessageValues } from "./message-pieces.js";

const english = createFormatter({ locale: "en", timeZone: "UTC" });
const chinese = createFormatter({ locale: "zh", timeZone: "UTC" });
// The receipt's icon, from its code point: tests carry no emojis.
const done = String.fromCodePoint(0x2705);

describe("a message as its pieces", () => {
  it("keeps each bare value apart from the message's own words", () => {
    expect(
      english.pieces("receipt.filled", { result: "0.5 BNB → 313 USDT", explorerLink: "<x>" }),
    ).toStrictEqual([
      { kind: "words", text: `${done} Done: ` },
      { kind: "value", name: "result", text: "0.5 BNB → 313 USDT" },
      { kind: "words", text: " · " },
      { kind: "value", name: "explorerLink", text: "<x>" },
    ]);
  });

  it("keeps a bare value apart inside the branch a select picks", () => {
    const values = { size: "share", share: "50.00%", token: "`PEPE`" };
    expect(english.pieces("card.order.sell", values)).toStrictEqual([
      { kind: "words", text: "sell " },
      { kind: "value", name: "share", text: "50.00%" },
      { kind: "words", text: " of your " },
      { kind: "value", name: "token", text: "`PEPE`" },
    ]);
  });

  it("writes a select's choice, a plural's count and a value used in a select as words", () => {
    expect(english.pieces("cmd.status.summary", { version: "1.0", state: "paused" })).toStrictEqual(
      [
        { kind: "words", text: "binference " },
        { kind: "value", name: "version", text: "1.0" },
        { kind: "words", text: " is paused." },
      ],
    );
    expect(english.pieces("card.stake.unstakeLater", { days: 7 })).toStrictEqual([
      { kind: "words", text: "Unstaking later takes 7 days before you can claim it" },
    ]);
  });

  it("refuses a key no file holds, and values that leave out an argument", () => {
    expect(() => english.pieces("reason.not_a_reason")).toThrow(
      expect.objectContaining({ code: "i18n.unknown_message" }),
    );
    expect(() => english.pieces("reason.daily_cap", { used: "$1.00" })).toThrow(
      expect.objectContaining({ code: "i18n.bad_values" }),
    );
  });

  it.each<[string, (text: string) => MessageValues]>([
    ["card.header", (text) => ({ action: "swap", agent: text, mode: "live" })],
    ["card.send.name", (text) => ({ amount: text, payee: text, address: text })],
    ["card.order.sell", (text) => ({ size: "share", share: text, token: text })],
    [
      "receipt.bridgeDelivered",
      (text) => ({ chain: text, recipient: text, received: text, explorerLink: text }),
    ],
    ["reason.nothing_to_claim", (text) => ({ readyAt: text })],
  ])("joins the pieces of %s into the message, in both languages", (key, valuesOf) => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 40 }), (text) => {
        const values = valuesOf(text);
        const formatters = [english, chinese];
        const joined = formatters.map((formatter) =>
          formatter
            .pieces(key, values)
            .map((piece) => piece.text)
            .join(""),
        );
        expect(joined).toStrictEqual(formatters.map((formatter) => formatter.message(key, values)));
      }),
    );
  });
});
