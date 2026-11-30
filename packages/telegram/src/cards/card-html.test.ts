import { accountRefSchema } from "@binference/chain";
import { bpsSchema } from "@binference/core";
import { type CardAction, type CardClosing, type CardFacts, drawCard } from "@binference/engine";
import type { ReceiptAfter } from "@binference/engine/surfaces";
import { createFormatter, displayOutsideText } from "@binference/i18n";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  accountRef,
  assetsWith,
  cardExpiresAtMs,
  pepeBuyFacts,
  receiptSummaryOf,
  receiptTxHash,
  refs,
  swapFacts,
  takeProfitAction,
} from "../testing/card-fixtures.js";
import { type FakeEntity, parseFakeHtml } from "../testing/fake-html.js";
import { type CardDisplay, cardHtml, receiptHtml } from "./card-html.js";

// The status icons of spec 4, from their code points: code and tests carry no emojis.
const icons = {
  waiting: String.fromCodePoint(0x1f7e1),
  done: String.fromCodePoint(0x2705),
  refused: String.fromCodePoint(0x274c),
  live: String.fromCodePoint(0x1f534),
  paper: String.fromCodePoint(0x1f9ea),
  warning: `${String.fromCodePoint(0x26a0)}${String.fromCodePoint(0xfe0f)}`,
};
const english = createFormatter({ locale: "en", timeZone: "UTC" });
const display: CardDisplay = { formatter: english, assets: assetsWith() };
const recipient = accountRef("fake:1:0xAbCdEf0123456789aBcDeF0123456789AbCdEf12");
const oneUsdt = { asset: refs.usdt, base: 10n ** 18n };
const onePepe = { asset: refs.pepe, base: 10n ** 18n };
const pepeSale = {
  kind: "sell",
  amount: onePepe,
  minOut: oneUsdt,
  place: { curve: "Flap" },
} as const satisfies CardAction;

// What a reader sees: Telegram's parse of the HTML, which must parse.
function shown(html: string) {
  const parsed = parseFakeHtml(html);
  expect(parsed.ok).toBe(true);
  return parsed.ok ? parsed.value : { text: "", entities: [] };
}

function linesOf(facts: CardFacts, cardDisplay: CardDisplay = display): readonly string[] {
  return shown(cardHtml(drawCard(facts), cardDisplay)).text.split("\n");
}

function actionLineOf(action: CardAction): string {
  return linesOf({ ...swapFacts, action })[1] ?? "";
}

// The entity Telegram makes over a part of a message's text, at its first place in the text.
function entityOn(text: string, type: string, part: string): FakeEntity {
  return { type, offset: text.indexOf(part), length: part.length };
}

// A closed card's receipt alone, with what followed its confirmation when given.
function receiptOf(closing: CardClosing, after?: ReceiptAfter): string {
  return receiptHtml({ closing, after }, display);
}

describe("a card in Telegram HTML", () => {
  it("draws the swap card of spec 4 in English: its header bold, the agent's words in italics", () => {
    const html = cardHtml(drawCard(swapFacts), display);
    expect(html).toContain("network ≈ &lt;$0.01");
    const header = `${icons.waiting} Confirm swap · main · ${icons.live} Live`;
    const reason = 'Agent says: "Taking profit as you asked at $625"';
    const text = [
      header,
      "Sell 0.5 BNB → at least 312.4 USDT",
      "Route: KyberSwap: PancakeSwap v3 92.00%, Infinity 8.00% · impact 0.08% · max slippage 0.50%",
      "Fees: network ≈ <$0.01 · private send",
      `Check: ${icons.done} you receive 313.95 USDT in the simulation · ${icons.done} USDT verified`,
      reason,
      "Expires at 14:32:05",
    ].join("\n");
    expect(shown(html)).toStrictEqual({
      text,
      entities: [
        entityOn(text, "bold", header),
        entityOn(text, "italic", reason),
        entityOn(text, "italic", "Expires at 14:32:05"),
      ],
    });
  });

  it("sets the warnings in a row apart in one quote", () => {
    const facts: CardFacts = { ...pepeBuyFacts, isPaper: true };
    const { text, entities } = shown(cardHtml(drawCard(facts), display));
    const warnings = text.split("\n").filter((line) => line.startsWith(icons.warning));
    const paper = `${icons.paper} Paper mode: nothing is sent on chain`;
    expect(warnings.length).toBeGreaterThan(0);
    expect(entities.filter((entity) => entity.type === "blockquote")).toStrictEqual([
      entityOn(text, "blockquote", [...warnings, paper].join("\n")),
    ]);
  });

  it("shows a token named <b> as text, never as a tag", () => {
    const html = cardHtml(drawCard(pepeBuyFacts), {
      ...display,
      assets: assetsWith({ symbol: "<b>" }),
    });
    expect(html).toContain("&lt;b&gt; (0x6982…1933)");
    const { text, entities } = shown(html);
    expect(entities.map((entity) => entity.type)).not.toContain("text_link");
    expect(text).toContain("Sell 0.1 BNB → at least 1,000,000 <b> (0x6982…1933)");
  });

  it("follows an unverified token's symbol with its short address everywhere", () => {
    const lines = linesOf(pepeBuyFacts);
    expect(lines).toContain(
      `Check: ${icons.done} you receive 1,000,000 PEPE (0x6982…1933) in the simulation · ${icons.done} PEPE (0x6982…1933) passed the risk checks`,
    );
  });

  it("makes bidi overrides, zero-width characters and line breaks in a name visible", () => {
    const assets = assetsWith({ symbol: "PE‮PE​\n" });
    const lines = linesOf(pepeBuyFacts, { ...display, assets });
    expect(lines[1]).toBe(
      "Sell 0.1 BNB → at least 1,000,000 PE\\u{202E}PE\\u{200B}\\u{A} (0x6982…1933)",
    );
  });

  it("cuts a symbol past 16 characters and the agent's reason past 200", () => {
    const assets = assetsWith({ symbol: "A".repeat(17) });
    const facts = { ...pepeBuyFacts, reason: "x".repeat(201) };
    const lines = linesOf(facts, { ...display, assets });
    expect(lines[1]).toBe(`Sell 0.1 BNB → at least 1,000,000 ${"A".repeat(15)}… (0x6982…1933)`);
    expect(lines).toContain(`Agent says: "${"x".repeat(199)}…"`);
  });

  it("shows any outside text as text, made visible and cut, in a card Telegram parses", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 300 }), (outside) => {
        const facts: CardFacts = {
          ...pepeBuyFacts,
          agentName: outside,
          reason: outside,
          action: {
            kind: "launchToken",
            symbol: outside,
            name: outside,
            venue: outside,
            pair: refs.pepe,
            firstBuy: oneUsdt,
          },
        };
        const assets = assetsWith({ symbol: outside });
        const { text, entities } = shown(cardHtml(drawCard(facts), { ...display, assets }));
        const timesShown = (length: number): number =>
          text.split(displayOutsideText(outside, length)).length - 1;
        expect(entities.map((entity) => entity.type)).not.toContain("text_link");
        expect(timesShown(16)).toBeGreaterThanOrEqual(4);
        expect(timesShown(40)).toBeGreaterThanOrEqual(3);
        expect(timesShown(200)).toBeGreaterThanOrEqual(1);
      }),
    );
  });

  it.each<[string, CardAction, string]>([
    [
      "buy",
      { kind: "buy", token: refs.pepe, spend: oneUsdt, place: { curve: "Flap" } },
      "Buy PEPE (0x6982…1933) with 1 USDT · on the Flap curve",
    ],
    [
      "buy",
      { kind: "buy", token: refs.pepe, spend: oneUsdt, place: { pool: "KyberSwap" } },
      "Buy PEPE (0x6982…1933) with 1 USDT · on KyberSwap",
    ],
    [
      "sell",
      { kind: "sell", amount: oneUsdt, minOut: oneUsdt, place: { pool: "PancakeSwap v3" } },
      "Sell 1 USDT → at least 1 USDT · on PancakeSwap v3",
    ],
    [
      "sell",
      { kind: "sell", amount: onePepe, minOut: oneUsdt, place: { curve: "Flap" } },
      "Sell 1 PEPE (0x6982…1933) → at least 1 USDT · on the Flap curve",
    ],
    [
      "sell",
      { ...pepeSale, share: bpsSchema.parse(2_500) },
      "Sell 25.00% of your PEPE (0x6982…1933) (1 PEPE (0x6982…1933)) → at least 1 USDT · on the Flap curve",
    ],
    [
      "sell",
      { ...pepeSale, share: bpsSchema.parse(10_000) },
      "Sell all your PEPE (0x6982…1933) (1 PEPE (0x6982…1933)) → at least 1 USDT · on the Flap curve",
    ],
    [
      "send",
      { kind: "send", amount: oneUsdt, recipient },
      "Send 1 USDT to 0xAbCdEf0123456789aBcDeF0123456789AbCdEf12",
    ],
    [
      "revokeApproval",
      { kind: "revokeApproval", token: refs.usdt, spender: recipient },
      "Remove 0xAbCd…Ef12's approval for USDT",
    ],
    [
      "stake",
      { kind: "stake", action: "unstake", amount: oneUsdt, validator: recipient, readyInDays: 7 },
      "Unstake 1 USDT from 0xAbCd…Ef12 · ready in 7 days",
    ],
    [
      "bridge",
      { kind: "bridge", amount: oneUsdt, chain: "Base", recipient, minutes: 15 },
      "Bridge 1 USDT to Base · to 0xAbCdEf0123456789aBcDeF0123456789AbCdEf12 · about 15 min",
    ],
    [
      "cexOrder",
      { kind: "cexOrder", side: "buy", size: "0.5", market: "BNBUSDT", price: "612.3" },
      "Binance buy 0.5 BNBUSDT at 612.3",
    ],
    [
      "registerIdentity",
      { kind: "registerIdentity", agent: "main" },
      "Register main on chain (ERC-8004)",
    ],
    [
      "rescue",
      {
        kind: "rescue",
        address: recipient,
        tokenCount: 1,
        walletCount: 2,
        valueUsdMicros: 5_000_000n,
      },
      "Move everything to your rescue address 0xAbCd…Ef12: 1 token from 2 wallets, about $5.00",
    ],
  ])("draws a %s card's action line", (_kind, action, line) => {
    expect(actionLineOf(action)).toBe(line);
  });

  it("says a curve trade on a venue without deadlines has no time limit", () => {
    const facts: CardFacts = {
      ...swapFacts,
      action: pepeSale,
      warnings: { ...swapFacts.warnings, hasNoDeadline: true },
    };
    const warning = `${String.fromCodePoint(0x26a0)}${String.fromCodePoint(0xfe0f)}`;
    expect(linesOf(facts)).toContain(
      `${warning} This trade has no time limit: if it is delayed, it can still fill later, never below the minimum received`,
    );
    expect(linesOf(swapFacts).join("\n")).not.toContain("no time limit");
  });

  it("names why auto mode asks, with the MCP client's name shown as outside text", () => {
    const facts: CardFacts = {
      ...swapFacts,
      warnings: {
        hasUnusualName: false,
        isNewAddress: false,
        taxBps: bpsSchema.parse(300),
        autoAsk: { code: "mcp", client: "<Claude Code>" },
      },
    };
    const html = cardHtml(drawCard(facts), display);
    expect(shown(html).text).toContain("Auto mode asks you here: proposed from <Claude Code>");
    expect(html).toContain("proposed from &lt;Claude Code&gt;");
  });

  it("refuses to draw a card that names an asset without its symbol and decimals", () => {
    expect(() => cardHtml(drawCard(swapFacts), { ...display, assets: {} })).toThrow(
      expect.objectContaining({ code: "engine.card_asset_unknown" }),
    );
  });

  it.each([
    [
      "an answer here",
      {
        outcome: "confirmed",
        answeredBy: { surface: "telegram", by: "tg:1" },
        atMs: cardExpiresAtMs - 25_000,
      },
      `${icons.done} Confirmed on Telegram at 14:31:40 · sending`,
    ],
    [
      "an answer in the console",
      { outcome: "denied", answeredBy: { surface: "console", by: "dev_1" }, atMs: 0 },
      `${icons.refused} Cancelled on the console`,
    ],
    ["the card timer", { outcome: "expired", atMs: 0 }, `${icons.refused} Expired with no answer`],
  ] as const)("draws the receipt of %s", (_name, closing, receipt) => {
    expect(shown(receiptOf(closing)).text).toBe(receipt);
  });

  it("draws the receipt of a paper fill with what it sold and bought", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const closing = { outcome: "confirmed", answeredBy, atMs: 0 } as const;
    const fill = {
      amountIn: { asset: refs.bnb, base: 5n * 10n ** 17n },
      amountOut: { asset: refs.usdt, base: 31_395n * 10n ** 16n },
    };
    expect(shown(receiptOf(closing, { kind: "paper", fill })).text).toBe(
      `${icons.paper} Paper fill: 0.5 BNB → 313.95 USDT`,
    );
  });

  it("links how a confirmed live trade or launch ended on chain to its explorer page", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const closing = { outcome: "confirmed", answeredBy, atMs: 0 } as const;
    const explorerLink = `https://bscscan.com/tx/0x${"ab".repeat(32)}`;
    const fill = {
      amountIn: { asset: refs.bnb, base: 10n ** 16n },
      amountOut: { asset: refs.pepe, base: 31_395n * 10n ** 18n },
    };
    const token = refs.pepe;
    const receipts = [
      receiptOf(closing, { kind: "filled", fill, tx: { explorerLink } }),
      receiptOf(closing, { kind: "launched", token, fill, tx: { explorerLink } }),
      receiptOf(closing, { kind: "launched", token, tx: { explorerLink } }),
      receiptOf(closing, { kind: "landed", tx: { explorerLink } }),
      receiptOf(closing, { kind: "failed", reason: "reverted", tx: { explorerLink } }),
    ].map(shown);
    const link = "View on bscscan.com";
    expect(receipts.map(({ text }) => text)).toStrictEqual([
      `${icons.done} Done: 0.01 BNB → 31,395 PEPE (0x6982…1933) · ${link}`,
      `${icons.done} Launched PEPE (0x6982…1933): first buy 0.01 BNB → 31,395 PEPE (0x6982…1933) · ${link}`,
      `${icons.done} Launched PEPE (0x6982…1933) · ${link}`,
      `${icons.done} Done on chain · ${link}`,
      `${icons.refused} Failed on chain: the transaction reverted; only the network fee was spent · ${link}`,
    ]);
    expect(receipts.map(({ entities }) => entities)).toStrictEqual(
      receipts.map(({ text }) => [{ ...entityOn(text, "text_link", link), url: explorerLink }]),
    );
  });

  it("keeps an explorer page that is no web address as its text, never a link", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const closing = { outcome: "confirmed", answeredBy, atMs: 0 } as const;
    const pages = ["javascript:alert(1)", "bscscan.com/tx/0x01", '<a href="https://x.io">x</a>'];
    const receipts = pages.map((explorerLink) =>
      shown(receiptOf(closing, { kind: "landed", tx: { explorerLink } })),
    );
    expect(receipts).toStrictEqual(
      pages.map((page) => ({ text: `${icons.done} Done on chain · ${page}`, entities: [] })),
    );
  });

  it("keeps what the card confirmed above the receipt, its header bold and no longer waiting", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const closing = { outcome: "confirmed", answeredBy, atMs: 0 } as const;
    const explorerLink = `https://bscscan.com/tx/0x${"ab".repeat(32)}`;
    const fill = {
      amountIn: { asset: refs.bnb, base: 5n * 10n ** 17n },
      amountOut: { asset: refs.usdt, base: 31_395n * 10n ** 16n },
    };
    const summary = receiptSummaryOf(swapFacts);
    const after = { kind: "filled", fill, tx: { explorerLink } } as const;
    const { text, entities } = shown(receiptHtml({ closing, after, summary }, display));
    const header = `Swap · main · ${icons.live} Live`;
    expect(text).toBe(
      [
        header,
        "Sell 0.5 BNB → at least 312.4 USDT",
        `${icons.done} Done: 0.5 BNB → 313.95 USDT · View on bscscan.com`,
      ].join("\n"),
    );
    expect(entities).toStrictEqual([
      entityOn(text, "bold", header),
      { ...entityOn(text, "text_link", "View on bscscan.com"), url: explorerLink },
    ]);
  });

  it("names what a rescue moved and where, the first five and how many more", () => {
    const closing = {
      outcome: "confirmed",
      answeredBy: { surface: "cli", by: "cli" },
      atMs: 0,
    } as const;
    const tx = { explorerLink: "https://scan.example.invalid/tx/0x01" };
    const rescue = accountRefSchema.parse("fake:1:0x71D8a1b2c3d4e5f60718293a4b5c6d7e8f901234");
    const bnb = { asset: refs.bnb, base: 5n * 10n ** 17n };
    const usdt = { asset: refs.usdt, base: 12n * 10n ** 18n };
    const two = receiptOf(closing, { kind: "rescued", moved: [bnb, usdt], rescue, tx });
    const seven = [bnb, usdt, usdt, usdt, usdt, usdt, usdt] as const;
    const many = receiptOf(closing, { kind: "rescued", moved: seven, rescue, tx });
    const link = "View on scan.example.invalid";
    expect([shown(two).text, shown(many).text]).toStrictEqual([
      `${icons.done} Moved to your rescue address 0x71D8…1234: 0.5 BNB, 12 USDT · ${link}`,
      `${icons.done} Moved to your rescue address 0x71D8…1234: 0.5 BNB, 12 USDT, 12 USDT, 12 USDT, 12 USDT and 2 other tokens · ${link}`,
    ]);
    // The rescue address shows shortened, so it stays plain: a copy of it is of no use.
    expect(shown(two).entities.map((entity) => entity.type)).toStrictEqual(["text_link"]);
  });

  it("names the transaction by its short hash on a chain with no block explorer", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const closing = { outcome: "confirmed", answeredBy, atMs: 0 } as const;
    const tx = { hash: receiptTxHash };
    const fill = {
      amountIn: { asset: refs.bnb, base: 10n ** 16n },
      amountOut: { asset: refs.usdt, base: 6n * 10n ** 18n },
    };
    const receipts = [
      receiptOf(closing, { kind: "landed", tx }),
      receiptOf(closing, { kind: "filled", fill, tx }),
      receiptOf(closing, { kind: "failed", reason: "reverted", tx }),
    ];
    const shownReceipts = receipts.map(shown);
    expect(shownReceipts.map(({ text }) => text)).toStrictEqual([
      `${icons.done} Done on chain · transaction 0xcdcd…cdcd`,
      `${icons.done} Done: 0.01 BNB → 6 USDT · transaction 0xcdcd…cdcd`,
      `${icons.refused} Failed on chain: the transaction reverted; only the network fee was spent · transaction 0xcdcd…cdcd`,
    ]);
    // The short hash stays plain: a copy of it is of no use.
    expect(shownReceipts.map(({ entities }) => entities)).toStrictEqual([[], [], []]);
  });

  it("draws a confirmed card that ended without sending, or whose send is not known yet", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const closing = { outcome: "confirmed", answeredBy, atMs: 0 } as const;
    const receipts = [
      receiptOf(closing, { kind: "refused", reason: "launch_unread" }),
      receiptOf(closing, { kind: "unsent" }),
      receiptOf(closing, { kind: "done" }),
      receiptOf(closing, { kind: "unknown" }),
    ];
    expect(receipts.map((html) => shown(html).text)).toStrictEqual([
      expect.stringMatching(new RegExp(`^${icons.refused} Not sent: .+`, "u")),
      `${icons.refused} Not sent: it ended before it was signed`,
      `${icons.done} Done, with nothing to send on chain`,
      `${String.fromCodePoint(0x26a0)}${String.fromCodePoint(0xfe0f)} Sent, result not known yet; checking the chain`,
    ]);
  });

  it("draws what a confirmed unfreeze or auto order took effect as, never sending", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const closing = { outcome: "confirmed", answeredBy, atMs: 0 } as const;
    const order = takeProfitAction;
    const receipts = [
      receiptOf(closing, { kind: "unfrozen", scope: "agent", agent: "<b>main</b>" }),
      receiptOf(closing, { kind: "unfrozen", scope: "install", agentCount: 2 }),
      receiptOf(closing, { kind: "orderActive", order, isPaper: false }),
      receiptOf(closing, { kind: "orderActive", order, isPaper: true }),
      receiptOf(closing, { kind: "orderUnstarted", why: "expired" }),
      receiptOf(closing, { kind: "orderUnstarted", why: "cancelled" }),
    ];
    const summary = "Take-profit, sell all your PEPE (0x6982…1933) when the price reaches $3.10";
    const until = english.dateTime(order.expiresAtMs);
    expect(receipts.map((html) => shown(html).text)).toStrictEqual([
      `${icons.done} Unfrozen: <b>main</b> trades again within its limits`,
      `${icons.done} Unfrozen: every agent (2 were frozen), and new agents start unfrozen`,
      `${icons.done} Auto order active: ${summary} · until ${until}`,
      `${icons.paper} Paper auto order active: ${summary} · until ${until}`,
      `${icons.refused} Auto order not started: it expired before the confirmation`,
      `${icons.refused} Auto order not started: it was cancelled first`,
    ]);
  });
});
