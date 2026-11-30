import { createFormatter } from "@binference/i18n";
import { describe, expect, it } from "vitest";
import { pieceRuns } from "./piece-runs.js";

describe("a card line's pieces as runs, in Chinese", () => {
  it("labels a receipt's explorer link in Chinese", () => {
    const chinese = createFormatter({ locale: "zh", timeZone: "UTC" });
    const page = "https://bscscan.com/tx/0x01";
    const pieces = [{ kind: "value", name: "explorerLink", type: "text", text: page }] as const;
    expect(pieceRuns(pieces, chinese)).toStrictEqual([
      { text: "在 bscscan.com 查看", marks: [{ kind: "link", href: page }] },
    ]);
  });
});
