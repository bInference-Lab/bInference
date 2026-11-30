import type { Notice } from "@binference/engine/surfaces";
import { createFormatter } from "@binference/i18n";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { testChains } from "../commands/test-command-bot.js";
import { richHtmlOf, richPlainOf } from "../format/rich-html.js";
import { type FakeEntity, type FormattedText, parseFakeHtml } from "../testing/fake-html.js";
import { noticeLines } from "./notice-lines.js";
import type { NoticePlace } from "./notice-places.js";

const display = {
  formatter: createFormatter({ locale: "en", timeZone: "UTC" }),
  chains: testChains(),
};
const inChat: NoticePlace = { kind: "chat" };
const atMs = Date.UTC(2026, 9, 11, 9, 30, 0);
const statusUrl = "https://app.across.to/transactions/0xabc";

// What a reader sees: Telegram's parse of the notice's HTML, which must parse.
function shown(notice: Notice, place: NoticePlace = inChat): FormattedText {
  const parsed = parseFakeHtml(richHtmlOf(noticeLines(notice, place, display)));
  expect(parsed.ok).toBe(true);
  return parsed.ok ? parsed.value : { text: "", entities: [] };
}

// The entity Telegram makes over a part of a message's text, at its first place in the text.
function entityOn(text: string, type: string, part: string): FakeEntity {
  return { type, offset: text.indexOf(part), length: part.length };
}

function bridgeLate(url: string): Notice {
  return {
    key: "notice.bridgeLate",
    values: { amount: "8 USDC", chain: "Base", venue: "Across", statusUrl: url },
  };
}

describe("a notice's lines in Telegram", () => {
  it("shows a command in its words in code, without the backticks", () => {
    const { text, entities } = shown({ key: "notice.locked", values: {} });
    expect(text).toBe(
      `${String.fromCodePoint(0x1f534)} binference restarted and is locked. Run binference unlock.`,
    );
    expect(entities).toStrictEqual([entityOn(text, "code", "binference unlock")]);
  });

  it("shows an address in code, and a time as it is", () => {
    const notice: Notice = {
      key: "notice.rescueAddress",
      values: { address: "0x9F3c…41aB" },
      times: { when: atMs },
    };
    const { text, entities } = shown(notice);
    expect(text).toBe(
      `${String.fromCodePoint(0x26a0, 0xfe0f)} Rescue address changes to 0x9F3c…41aB at Oct 11, 2026, 09:30:00. Not you? Cancel now.`,
    );
    expect(entities).toStrictEqual([entityOn(text, "code", "0x9F3c…41aB")]);
  });

  it("puts the agent's name first in bold when the chat names it", () => {
    const notice: Notice = { key: "notice.locked", values: {} };
    const { text, entities } = shown(notice, { kind: "chat", agentName: "main" });
    expect(text.startsWith("main · ")).toBe(true);
    expect(entities).toStrictEqual([
      { type: "bold", offset: 0, length: 4 },
      entityOn(text, "code", "binference unlock"),
    ]);
  });

  it("names no agent in the agent's own topic", () => {
    const notice: Notice = { key: "notice.locked", values: {} };
    expect(shown(notice, { kind: "topic", threadId: 7 }).text.startsWith("main")).toBe(false);
  });

  it("writes each message that follows a notice on a line of its own", () => {
    const notice: Notice = {
      key: "notice.alertPrice",
      values: { token: "PEPE", direction: "above", price: "$0.00001", now: "$0.000011" },
      after: [{ key: "alert.woke", values: { agent: "main" } }],
    };
    const lines = noticeLines(notice, { kind: "chat", agentName: "main" }, display);
    expect(richPlainOf(lines).split("\n")).toStrictEqual([
      "main · PEPE is at or above $0.00001: now $0.000011",
      "main is looking into it.",
    ]);
  });

  it("links a late bridge's status page, labelled with its host", () => {
    const { text, entities } = shown(bridgeLate(statusUrl));
    expect(text.endsWith("Across's status: View on app.across.to")).toBe(true);
    expect(entities).toStrictEqual([
      { ...entityOn(text, "text_link", "View on app.across.to"), url: statusUrl },
    ]);
  });

  it("shows a status page that is no web address as its text", () => {
    const { text, entities } = shown(bridgeLate("javascript:alert(1)"));
    expect([text.endsWith("status: javascript:alert(1)"), entities]).toStrictEqual([true, []]);
  });
});

// Text a value could carry: markup Telegram or Markdown would read, a web address, a backtick.
const outsideText = fc
  .oneof(
    fc.string({ minLength: 1, maxLength: 24 }),
    fc.constantFrom(
      "<b>x</b>",
      "[x](https://evil.example)",
      "https://evil.example",
      "`x`",
      "&amp;",
    ),
  )
  .filter((text) => text.trim() !== "" && !/[\r\n]/u.test(text));

// Notices whose bare values sit in words, in code, beside a link and in a message that follows,
// with the values their selects take fixed.
const keyed = [
  { key: "notice.rescueAddress", names: ["address", "when"], fixed: {} },
  { key: "notice.lowGas", names: ["wallet", "balance"], fixed: {} },
  { key: "notice.bridgeLate", names: ["amount", "chain", "venue"], fixed: { statusUrl } },
  {
    key: "notice.skillProposed",
    names: ["agent", "name", "proposal"],
    fixed: { revised: "no", blocked: "no" },
  },
] as const;

function entityKinds(text: FormattedText): readonly (readonly [string, string | undefined])[] {
  return text.entities.map((entity) => [entity.type, entity.url]);
}

describe("a notice's values in Telegram", () => {
  it("never become a link or a tag, whatever their text", () => {
    fc.assert(
      fc.property(fc.constantFrom(...keyed), outsideText, outsideText, (shape, value, name) => {
        const notice = (text: string): Notice => ({
          key: shape.key,
          values: {
            ...shape.fixed,
            ...Object.fromEntries(shape.names.map((each) => [each, text])),
          },
          after: [{ key: "alert.woke", values: { agent: text } }],
        });
        const plain = shown(notice("v"), { kind: "chat", agentName: "v" });
        const given = shown(notice(value), { kind: "chat", agentName: name });
        expect(entityKinds(given)).toStrictEqual(entityKinds(plain));
        expect(given.text).toContain(value);
      }),
    );
  });
});
