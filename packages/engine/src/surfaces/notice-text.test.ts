import { assetRefSchema } from "@binference/chain";
import { createFormatter } from "@binference/i18n";
import { describe, expect, it } from "vitest";
import { testChains } from "../operations/test-engine.js";
import { lockedNotice } from "../pushes/locked-notice.js";
import { noticePush, noticeSchema } from "../pushes/notice-push.js";
import { noticePieces, noticeText } from "./notice-text.js";

const display = {
  formatter: createFormatter({ locale: "en", timeZone: "UTC" }),
  chains: testChains(),
};
const atMs = Date.UTC(2026, 9, 11, 9, 30, 0);
const coin = assetRefSchema.parse("fake:1/slip44:1");
const pepe = assetRefSchema.parse("fake:1/erc20:0x6982508145454Ce325dDbE47a25d4ec3d2311933");

// A notice as a surface gets it: the push's data read back through the schema.
function received(push: ReturnType<typeof noticePush>) {
  return noticeSchema.parse(JSON.parse(JSON.stringify(push.data)));
}

describe("a notice as the owner reads it", () => {
  it("writes a notice with plain values as its message says", () => {
    expect(noticeText(received(lockedNotice()), display)).toBe(
      `${String.fromCodePoint(0x1f534)} binference restarted and is locked. Run \`binference unlock\`.`,
    );
  });

  it("writes each time as the day and time in the owner's timezone", () => {
    const push = noticePush({
      key: "notice.limitChange",
      values: { surface: "telegram", limit: "perTradeUsdMicros", pending: "yes" },
      times: { when: atMs },
    });
    expect(noticeText(received(push), display)).toBe(
      "Limit changed by Telegram: the per-trade cap changes at Oct 11, 2026, 09:30:00. Not you? Cancel now.",
    );
  });

  it("writes each amount in its token's units, or in base units of a token the registry lacks", () => {
    const low = (asset: typeof coin) =>
      noticePush({
        key: "notice.lowGas",
        values: { wallet: "0x0000000c" },
        amounts: { balance: { asset, base: 15n * 10n ** 14n } },
      });
    expect([
      noticeText(received(low(coin)), display),
      noticeText(received(low(pepe)), display),
    ]).toStrictEqual([
      `${String.fromCodePoint(0x26a0, 0xfe0f)} 0x0000000c has 0.0015 FAKE left for network fees. Add BNB.`,
      `${String.fromCodePoint(0x26a0, 0xfe0f)} 0x0000000c has 1500000000000000 0x6982…1933 left for network fees. Add BNB.`,
    ]);
  });

  it("names an unlisted token by the symbol its notice carries, with its short address", () => {
    const pepeInfo = { symbol: "PEPE\u202E", name: "Pepe", decimals: 18, verified: false };
    const push = noticePush({
      key: "notice.lowGas",
      values: { wallet: "0x0000000c" },
      amounts: { balance: { asset: pepe, base: 15n * 10n ** 17n } },
      assets: { [pepe]: pepeInfo },
    });
    expect(noticeText(received(push), display)).toBe(
      `${String.fromCodePoint(0x26a0, 0xfe0f)} 0x0000000c has 1.5 PEPE\\u{202E} (0x6982…1933) left for network fees. Add BNB.`,
    );
  });

  it("refuses notice data in another shape", () => {
    expect(noticeSchema.safeParse({ key: "notice.locked" }).success).toBe(false);
    expect(noticeSchema.safeParse({ key: "notice.locked", values: {}, extra: 1 }).success).toBe(
      false,
    );
  });

  it("writes each part as its own message first, a part's parts too", () => {
    const curve = { key: "launch.curve", values: { graduated: "no", progress: "42%" } };
    const launch = {
      key: "launch.line",
      values: {
        token: "PEPE 0x6982…1933",
        launchpad: "Flap",
        age: "3 min",
        tax: "1%",
        insiders: "2",
        creatorLaunches: "0",
      },
      parts: { curve },
    };
    const push = noticePush({ key: "notice.alertLaunch", values: {}, parts: { launch } });
    expect(noticeText(received(push), display)).toBe(
      "New launch passed your filters: PEPE 0x6982…1933 · Flap · 3 min ago · curve 42% · tax 1% · " +
        "2 insider wallets · creator's other launches in 30 days: 0",
    );
  });

  it("writes the amounts of a part in their token's units, and a paper fill with its mark", () => {
    const push = noticePush({
      key: "notice.fill",
      values: { mode: "paper" },
      parts: {
        orderKind: { key: "order.kind", values: { kind: "takeProfit" } },
        result: {
          key: "fill.sell",
          values: { received: "$12.40", price: "$0.0000075" },
          amounts: { amount: { asset: coin, base: 2n * 10n ** 18n } },
        },
      },
    });
    expect(noticeText(received(push), display)).toBe(
      `${String.fromCodePoint(0x1f9ea)} ${String.fromCodePoint(0x2705)} Take-profit filled: ` +
        "sold 2 FAKE for $12.40 at $0.0000075",
    );
  });

  it("writes each message that follows a notice on a line of its own", () => {
    const push = noticePush({
      key: "notice.alertPrice",
      values: { token: "PEPE", direction: "above", price: "$0.00001", now: "$0.000011" },
      after: [
        { key: "alert.woke", values: { agent: "main" } },
        { key: "alert.wakeSkipped", values: { agent: "main", count: "3" } },
      ],
    });
    expect(noticeText(received(push), display).split("\n")).toStrictEqual([
      "PEPE is at or above $0.00001: now $0.000011",
      "main is looking into it.",
      "3 more matches did not wake main: at most 10 wake-ups an hour.",
    ]);
  });

  it("writes the same notice line by line as pieces, each line's pieces joined its text", () => {
    const push = noticePush({
      key: "notice.lowGas",
      values: { wallet: "Main" },
      amounts: { balance: { asset: coin, base: 15n * 10n ** 14n } },
      after: [{ key: "alert.woke", values: { agent: "main" } }],
    });
    const notice = received(push);
    const lines = noticePieces(notice, display);
    expect(lines.map((pieces) => pieces.filter((piece) => piece.kind === "value"))).toStrictEqual([
      [
        { kind: "value", name: "wallet", text: "Main" },
        { kind: "value", name: "balance", text: "0.0015 FAKE" },
      ],
      [{ kind: "value", name: "agent", text: "main" }],
    ]);
    const joined = lines.map((pieces) => pieces.map((piece) => piece.text).join(""));
    expect(joined.join("\n")).toBe(noticeText(notice, display));
  });

  it("refuses parts nested deeper than two levels below the notice", () => {
    const leaf = { key: "launch.curve", values: {} };
    const deep = {
      key: "launch.line",
      values: {},
      parts: { curve: { ...leaf, parts: { x: leaf } } },
    };
    expect(
      noticeSchema.safeParse({ key: "notice.alertLaunch", values: {}, parts: { launch: deep } })
        .success,
    ).toBe(false);
  });
});
