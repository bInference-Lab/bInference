import type { Notice } from "@binference/engine/surfaces";
import { createFormatter } from "@binference/i18n";
import { describe, expect, it } from "vitest";
import { testChains } from "../commands/test-command-bot.js";
import { richHtmlOf } from "../format/rich-html.js";
import { parseFakeHtml } from "../testing/fake-html.js";
import { noticeLines } from "./notice-lines.js";

const display = {
  formatter: createFormatter({ locale: "zh", timeZone: "Asia/Shanghai" }),
  chains: testChains(),
};
const alarm = String.fromCodePoint(0x1f534);

describe("a notice's lines in Telegram, in Chinese", () => {
  it("shows the agent's name in bold, a command in code, and what follows on its own line", () => {
    const notice: Notice = {
      key: "notice.locked",
      values: {},
      after: [{ key: "alert.woke", values: { agent: "main" } }],
    };
    const lines = noticeLines(notice, { kind: "chat", agentName: "main" }, display);
    const parsed = parseFakeHtml(richHtmlOf(lines));
    expect(parsed).toStrictEqual({
      ok: true,
      value: {
        text: `main · ${alarm} binference 已重启并处于锁定状态。请运行 binference unlock。\nmain 正在查看。`,
        entities: [
          { type: "bold", offset: 0, length: 4 },
          { type: "code", offset: 36, length: 17 },
        ],
      },
    });
  });
});
