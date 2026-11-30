import { accountRefSchema } from "@binference/chain";
import { bpsSchema } from "@binference/core";
import { type CardAction, type CardClosing, drawCard } from "@binference/engine";
import type { ReceiptAfter } from "@binference/engine/surfaces";
import { createFormatter } from "@binference/i18n";
import { describe, expect, it } from "vitest";
import {
  assetsWith,
  cardExpiresAtMs,
  pepeBuyFacts,
  receiptSummaryOf,
  receiptTxHash,
  refs,
  swapFacts,
  takeProfitAction,
} from "../testing/card-fixtures.js";
import { parseFakeHtml } from "../testing/fake-html.js";
import { type CardDisplay, cardHtml, receiptHtml } from "./card-html.js";

const icons = {
  waiting: String.fromCodePoint(0x1f7e1),
  done: String.fromCodePoint(0x2705),
  refused: String.fromCodePoint(0x274c),
  live: String.fromCodePoint(0x1f534),
  paper: String.fromCodePoint(0x1f9ea),
};
const display: CardDisplay = {
  formatter: createFormatter({ locale: "zh", timeZone: "UTC" }),
  assets: assetsWith(),
};

function textOf(html: string): string {
  const parsed = parseFakeHtml(html);
  return parsed.ok ? parsed.value.text : parsed.error;
}

// A closed card's receipt alone, with what followed its confirmation when given.
function receiptOf(closing: CardClosing, after?: ReceiptAfter): string {
  return receiptHtml({ closing, after }, display);
}

describe("a card in Telegram HTML, in Chinese", () => {
  it("draws the swap card of spec 4 in Chinese", () => {
    expect(textOf(cardHtml(drawCard(swapFacts), display)).split("\n")).toStrictEqual([
      `${icons.waiting} 确认兑换 · main · ${icons.live} 实盘`,
      "卖出 0.5 BNB → 至少收到 312.4 USDT",
      "路由：KyberSwap：PancakeSwap v3 92.00%，Infinity 8.00% · 价格影响 0.08% · 滑点上限 0.50%",
      "费用：网络费约 <$0.01 · 私密发送",
      `检查：${icons.done} 模拟中你将收到 313.95 USDT · ${icons.done} USDT 已验证`,
      "Agent 说明：“Taking profit as you asked at $625”",
      "过期时间 14:32:05",
    ]);
  });

  it("keeps what the card confirmed above its receipt in Chinese, no longer waiting", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const closing = { outcome: "confirmed", answeredBy, atMs: 0 } as const;
    const explorerLink = `https://bscscan.com/tx/0x${"ab".repeat(32)}`;
    const fill = {
      amountIn: { asset: refs.bnb, base: 5n * 10n ** 17n },
      amountOut: { asset: refs.usdt, base: 31_395n * 10n ** 16n },
    };
    const summary = receiptSummaryOf(swapFacts);
    const after = { kind: "filled", fill, tx: { explorerLink } } as const;
    const parsed = parseFakeHtml(receiptHtml({ closing, after, summary }, display));
    const header = `兑换 · main · ${icons.live} 实盘`;
    const text = [
      header,
      "卖出 0.5 BNB → 至少收到 312.4 USDT",
      `${icons.done} 已完成：0.5 BNB → 313.95 USDT · 在 bscscan.com 查看`,
    ].join("\n");
    const link = "在 bscscan.com 查看";
    expect(parsed).toStrictEqual({
      ok: true,
      value: {
        text,
        entities: [
          { type: "bold", offset: 0, length: header.length },
          {
            type: "text_link",
            offset: text.length - link.length,
            length: link.length,
            url: explorerLink,
          },
        ],
      },
    });
  });

  it("says in Chinese that a trade has no time limit", () => {
    const facts = { ...swapFacts, warnings: { ...swapFacts.warnings, hasNoDeadline: true } };
    expect(textOf(cardHtml(drawCard(facts), display)).split("\n")).toContain(
      `${String.fromCodePoint(0x26a0, 0xfe0f)} 此交易没有时限：如有延迟，之后仍可能成交，但绝不会低于至少收到的数量`,
    );
  });

  it("follows an unverified token's symbol with its short address in full-width brackets", () => {
    const lines = textOf(cardHtml(drawCard(pepeBuyFacts), display)).split("\n");
    expect(lines[1]).toBe("卖出 0.1 BNB → 至少收到 1,000,000 PEPE（0x6982…1933）");
  });

  const sale = {
    kind: "sell",
    amount: { asset: refs.usdt, base: 10n ** 18n },
    minOut: { asset: refs.bnb, base: 10n ** 16n },
    place: { curve: "Flap" },
  } as const satisfies CardAction;

  it.each<[string, CardAction, string]>([
    [
      "a buy on a curve",
      {
        kind: "buy",
        token: refs.usdt,
        spend: { asset: refs.bnb, base: 10n ** 17n },
        place: { curve: "Flap" },
      },
      "用 0.1 BNB 买入 USDT · 在 Flap 联合曲线",
    ],
    [
      "a buy in the pools",
      {
        kind: "buy",
        token: refs.usdt,
        spend: { asset: refs.bnb, base: 10n ** 17n },
        place: { pool: "KyberSwap" },
      },
      "用 0.1 BNB 买入 USDT · 在 KyberSwap",
    ],
    ["a sale of an amount", sale, "卖出 1 USDT → 至少收到 0.01 BNB · 在 Flap 联合曲线"],
    [
      "a sale of a share",
      { ...sale, share: bpsSchema.parse(5_000), place: { pool: "KyberSwap" } },
      "卖出你持有的 USDT 的 50.00%（1 USDT）→ 至少收到 0.01 BNB · 在 KyberSwap",
    ],
    [
      "a sale of all of it",
      { ...sale, share: bpsSchema.parse(10_000) },
      "卖出你持有的全部 USDT（1 USDT）→ 至少收到 0.01 BNB · 在 Flap 联合曲线",
    ],
  ])("draws %s in Chinese", (_name, action, line) => {
    const lines = textOf(cardHtml(drawCard({ ...swapFacts, action }), display)).split("\n");
    expect(lines[1]).toBe(line);
  });

  it("draws the receipts in Chinese", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const confirmed = { outcome: "confirmed", answeredBy, atMs: cardExpiresAtMs } as const;
    expect(textOf(receiptOf(confirmed))).toBe(
      `${icons.done} 已于 14:32:05 在 Telegram 确认 · 发送中`,
    );
    expect(textOf(receiptOf({ outcome: "expired", atMs: 0 }))).toBe(
      `${icons.refused} 未回复，已过期`,
    );
    const fill = {
      amountIn: { asset: refs.bnb, base: 5n * 10n ** 17n },
      amountOut: { asset: refs.usdt, base: 31_395n * 10n ** 16n },
    };
    expect(textOf(receiptOf(confirmed, { kind: "paper", fill }))).toBe(
      `${icons.paper} 模拟成交：0.5 BNB → 313.95 USDT`,
    );
    const explorerLink = `https://bscscan.com/tx/0x${"ab".repeat(32)}`;
    const link = "在 bscscan.com 查看";
    const token = refs.usdt;
    expect(
      [
        { kind: "filled", fill, tx: { explorerLink } } as const,
        { kind: "launched", token, fill, tx: { explorerLink } } as const,
        { kind: "launched", token, tx: { explorerLink } } as const,
        { kind: "landed", tx: { explorerLink } } as const,
        { kind: "failed", reason: "reverted", tx: { explorerLink } } as const,
      ].map((after) => textOf(receiptOf(confirmed, after))),
    ).toStrictEqual([
      `${icons.done} 已完成：0.5 BNB → 313.95 USDT · ${link}`,
      `${icons.done} 已发射 USDT：首笔买入 0.5 BNB → 313.95 USDT · ${link}`,
      `${icons.done} 已发射 USDT · ${link}`,
      `${icons.done} 已在链上完成 · ${link}`,
      expect.stringMatching(
        new RegExp(`^${icons.refused} 链上失败：.+ · ${link.replaceAll(".", "\\.")}$`, "u"),
      ),
    ]);
  });

  it("names what a rescue moved and where, in Chinese", () => {
    const closing = {
      outcome: "confirmed",
      answeredBy: { surface: "cli", by: "cli" },
      atMs: 0,
    } as const;
    const tx = { explorerLink: "https://scan.example.invalid/tx/0x01" };
    const rescue = accountRefSchema.parse("fake:1:0x71D8a1b2c3d4e5f60718293a4b5c6d7e8f901234");
    const moved = [
      { asset: refs.bnb, base: 5n * 10n ** 17n },
      { asset: refs.usdt, base: 12n * 10n ** 18n },
    ] as const;
    expect(textOf(receiptOf(closing, { kind: "rescued", moved, rescue, tx }))).toBe(
      `${icons.done} 已转到你的紧急转出地址 0x71D8…1234：0.5 BNB、12 USDT · 在 scan.example.invalid 查看`,
    );
  });

  it("names the transaction by its short hash on a chain with no block explorer", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const confirmed = { outcome: "confirmed", answeredBy, atMs: 0 } as const;
    const tx = { hash: receiptTxHash };
    expect(textOf(receiptOf(confirmed, { kind: "landed", tx }))).toBe(
      `${icons.done} 已在链上完成 · 交易 0xcdcd…cdcd`,
    );
  });

  it("draws a confirmed card that ended without sending in Chinese", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const confirmed = { outcome: "confirmed", answeredBy, atMs: 0 } as const;
    expect(
      [{ kind: "unsent" } as const, { kind: "done" } as const, { kind: "unknown" } as const].map(
        (after) => textOf(receiptOf(confirmed, after)),
      ),
    ).toStrictEqual([
      `${icons.refused} 未发送：在签名之前已结束`,
      `${icons.done} 已完成，无需在链上发送`,
      `${String.fromCodePoint(0x26a0)}${String.fromCodePoint(0xfe0f)} 已发送，结果待确认；正在检查链上记录`,
    ]);
  });

  it("draws what a confirmed unfreeze or auto order took effect as in Chinese", () => {
    const answeredBy = { surface: "telegram", by: "tg:1" } as const;
    const confirmed = { outcome: "confirmed", answeredBy, atMs: 0 } as const;
    const order = takeProfitAction;
    const summary = "止盈，当价格达到 $3.10 时，卖出你持有的全部 PEPE（0x6982…1933）";
    const until = display.formatter.dateTime(order.expiresAtMs);
    expect(
      [
        { kind: "unfrozen", scope: "agent", agent: "main" } as const,
        { kind: "unfrozen", scope: "install", agentCount: 2 } as const,
        { kind: "orderActive", order, isPaper: false } as const,
        { kind: "orderActive", order, isPaper: true } as const,
        { kind: "orderUnstarted", why: "expired" } as const,
        { kind: "orderUnstarted", why: "cancelled" } as const,
      ].map((after) => textOf(receiptOf(confirmed, after))),
    ).toStrictEqual([
      `${icons.done} 已解除冻结：main 可以在交易限额内再次交易`,
      `${icons.done} 已对全部 Agent 解除冻结（2 个曾被冻结），新建的 Agent 也不再冻结`,
      `${icons.done} 自动订单已生效：${summary}，截至 ${until}`,
      `${icons.paper} 模拟自动订单已生效：${summary}，截至 ${until}`,
      `${icons.refused} 自动订单未生效：确认之前它已过期`,
      `${icons.refused} 自动订单未生效：它已先被取消`,
    ]);
  });
});
