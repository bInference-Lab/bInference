import { type CardLinePiece, createFormatter, type MessagePiece } from "@binference/i18n";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type FormattedText, parseFakeHtml } from "../testing/fake-html.js";
import { pieceRuns } from "./piece-runs.js";
import { richHtmlOf } from "./rich-html.js";

const english = createFormatter({ locale: "en", timeZone: "UTC" });
const code = { kind: "code" } as const;
const textBlock = { kind: "text" } as const;

type ValueType = "text" | "account" | "amount";

function words(text: string): CardLinePiece {
  return { kind: "words", text };
}

function value(name: string, text: string, type: ValueType = "text"): CardLinePiece {
  return { kind: "value", name, type, text };
}

// What a reader sees of one line, a value between two words: Telegram's parse of its HTML.
function shownAround(name: string, text: string, type: ValueType): FormattedText {
  const runs = pieceRuns([words("A "), value(name, text, type), words(" B")], english);
  const parsed = parseFakeHtml(richHtmlOf([{ block: textBlock, runs }]));
  return parsed.ok ? parsed.value : { text: parsed.error, entities: [] };
}

function isWebAddress(text: string): boolean {
  const protocol = URL.parse(text)?.protocol;
  return protocol === "https:" || protocol === "http:";
}

function linksOf(shown: FormattedText): readonly (string | undefined)[] {
  return shown.entities.filter((entity) => entity.type === "text_link").map((link) => link.url);
}

// Any text a value may hold: outside text, web addresses, and text that looks like markup.
const texts = fc.oneof(
  fc.string({ unit: "binary", maxLength: 60 }),
  fc.webUrl(),
  fc.constantFrom("[x](https://a.io)", "<b>x</b>", "a & b", "`x`", 'https://a.io/"<x>', "&amp;"),
);
const types = fc.constantFrom<ValueType>("text", "account", "amount");
const otherNames = fc.constantFrom("address", "recipient", "txHash", "agent", "reason", "symbol");
// An explorer page a receipt shows as its text: no web address, or not a text value.
const unlinkedPages = fc
  .tuple(texts, types)
  .filter(([text, type]) => type !== "text" || !isWebAddress(text));

describe("a card line's pieces as runs", () => {
  it("shows the words between a pair of backticks in code, and a backtick with no partner as text", () => {
    const pieces = [
      words("run `binference "),
      value("wallet", "main"),
      words("` now, and ` alone"),
    ];
    expect(pieceRuns(pieces, english)).toStrictEqual([
      { text: "run ", marks: [] },
      { text: "binference ", marks: [code] },
      { text: "main", marks: [code] },
      { text: " now, and ", marks: [] },
      { text: "`", marks: [] },
      { text: " alone", marks: [] },
    ]);
  });

  it("never reads a backtick in a value as code", () => {
    const pieces = [words("Sell "), value("token", "`PEPE`"), words(" now")];
    expect(pieceRuns(pieces, english)).toStrictEqual([
      { text: "Sell ", marks: [] },
      { text: "`PEPE`", marks: [] },
      { text: " now", marks: [] },
    ]);
  });

  it("shows a full address and a recipient in code, and a shortened account or hash as text", () => {
    const pieces = [
      value("spender", "0xAbCd…Ef12", "account"),
      value("address", "0x71C7656EC7ab88b098defB751B7401B5f6d8976F"),
      value("recipient", "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"),
      value("txHash", "0xcdcd…cdcd"),
      value("amount", "1 USDT", "amount"),
      value("agent", "main"),
    ];
    expect(pieceRuns(pieces, english).map((run) => run.marks)).toStrictEqual([
      [],
      [code],
      [code],
      [],
      [],
      [],
    ]);
  });

  it("links a receipt's explorer page labelled with its host, and leaves any other address as text", () => {
    const pages = [
      "https://www.bscscan.com/tx/0x01",
      "http://scan.example.invalid/tx/0x01",
      "javascript:alert(1)",
      "ftp://scan.example.invalid/tx",
      "bscscan.com/tx/0x01",
    ];
    expect(pages.map((page) => pieceRuns([value("explorerLink", page)], english))).toStrictEqual([
      [
        {
          text: "View on bscscan.com",
          marks: [{ kind: "link", href: "https://www.bscscan.com/tx/0x01" }],
        },
      ],
      [
        {
          text: "View on scan.example.invalid",
          marks: [{ kind: "link", href: "http://scan.example.invalid/tx/0x01" }],
        },
      ],
      [{ text: "javascript:alert(1)", marks: [] }],
      [{ text: "ftp://scan.example.invalid/tx", marks: [] }],
      [{ text: "bscscan.com/tx/0x01", marks: [] }],
    ]);
  });

  it("shows every value but an explorer page as its own text, never a link", () => {
    fc.assert(
      fc.property(otherNames, texts, types, (name, text, type) => {
        const shown = shownAround(name, text, type);
        expect(shown.text).toBe(`A ${text} B`);
        expect(linksOf(shown)).toStrictEqual([]);
      }),
    );
  });

  it("shows an explorer page that is no web address as its own text, never a link", () => {
    fc.assert(
      fc.property(unlinkedPages, ([text, type]) => {
        const shown = shownAround("explorerLink", text, type);
        expect(shown.text).toBe(`A ${text} B`);
        expect(linksOf(shown)).toStrictEqual([]);
      }),
    );
  });

  it("links an explorer page that is a web address to that address, labelled with its host", () => {
    // A URL's host may hold a quote, which `fc.webUrl()` never makes; the link's attribute holds it.
    const pages = fc.oneof(
      fc.webUrl(),
      fc.constantFrom('https://a"b.io/tx/0x01', "https://it's.example/tx/0x01", 'http://"/tx'),
    );
    fc.assert(
      fc.property(pages, (page) => {
        const url = new URL(page);
        const shown = shownAround("explorerLink", page, "text");
        expect(shown.text).toBe(`A View on ${url.host.replace(/^www\./u, "")} B`);
        expect(linksOf(shown)).toStrictEqual([url.href]);
      }),
    );
  });
});

describe("a plain message's pieces as runs", () => {
  // A notice's pieces: its values carry no card type, so each is text.
  const message: readonly MessagePiece[] = [
    { kind: "words", text: "Run `binference skill show " },
    { kind: "value", name: "proposal", text: "skp_1" },
    { kind: "words", text: "` for " },
    { kind: "value", name: "address", text: "0x9F3c…41aB" },
    { kind: "words", text: " of " },
    { kind: "value", name: "agent", text: "<b>main</b>" },
    { kind: "words", text: ": " },
    { kind: "value", name: "statusUrl", text: "https://bridge.test/transfer/0xd1" },
  ];

  it("reads its values as text: code by their argument, a page to open as a link", () => {
    expect(pieceRuns(message, english)).toStrictEqual([
      { text: "Run ", marks: [] },
      { text: "binference skill show ", marks: [code] },
      { text: "skp_1", marks: [code] },
      { text: " for ", marks: [] },
      { text: "0x9F3c…41aB", marks: [code] },
      { text: " of ", marks: [] },
      { text: "<b>main</b>", marks: [] },
      { text: ": ", marks: [] },
      {
        text: "View on bridge.test",
        marks: [{ kind: "link", href: "https://bridge.test/transfer/0xd1" }],
      },
    ]);
  });

  it("shows a status page that is no web address as its own text, never a link", () => {
    fc.assert(
      fc.property(
        texts.filter((text) => !isWebAddress(text)),
        (text) => {
          const runs = pieceRuns([{ kind: "value", name: "statusUrl", text }], english);
          expect(runs.flatMap((run) => run.marks)).toStrictEqual([]);
        },
      ),
    );
  });
});
