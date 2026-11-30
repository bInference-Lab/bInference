# 0473. Telegram cards show their structure and their receipts keep what was confirmed

Status: Accepted

Accepted by the lead on 2026-11-30, on the owner's choice of scope.

## Context

A confirmation card in Telegram is plain text: each line is filled in, then escaped whole. The
header reads like every other line, warnings sit among the facts, and the labels `card.route`,
`card.fees`, `card.check` and `card.reason` pad with spaces for a fixed-width font Telegram does
not use. The buttons have no colour, so Confirm and Cancel look alike.

When a card closes, its message becomes one receipt line. A swap card becomes "Paper fill: 0.01
FAKE → 20,000,000,000 TKN", and the owner no longer sees which card that was or what it asked. A
receipt's link to its transaction shows as a bare address of some 90 characters.

Decision 0370 gave the agent's chat text a fixed set of Telegram tags and left cards and
receipts to their own rendering. Card words come from binference's own messages, and every value
in them may come from outside: a token named `[x](https://…)` or `<b>` must show as itself.

## Decision

It amends decision 0370's last rule: cards and receipts are drawn with the same fixed tags.

- **Words and values apart.** The formatter writes a message as its pieces: the message's own
  words, and each value that fills a bare `{name}` argument as a piece of its own. A card line's
  pieces carry each value's card type and argument; a value that is a line of its own shows as
  that line's pieces. A line's plain text is its pieces joined, as before.
- **Markup from the words only.** Text between a pair of backticks in a message's own words shows
  in `code` without them; a backtick with no partner stays text. A value never becomes markup
  from its text. The text values `address` and `recipient`, which a card shows whole, show in
  `code`, so a tap copies them; an account or a hash the card shortens (`0xAbCd…Ef12`) stays
  plain, since a copy of it is of no use. A receipt's `explorerLink` shows as a link labelled
  `telegram.link.explorer`, "View on {explorer}" in English, `{explorer}` the address's host
  without `www.`, only when it is an `https:` or `http:` address; otherwise it shows as its text.
  The link's address is escaped for its attribute, `"` and `'` too, since a URL's host may hold
  them.
- **Line roles by key.** The header is bold. Every `card.warn.*` line, `card.bridge.otherToken`,
  `card.identity.public`, `card.launch.pinned` and `card.launch.startPublishes` sit in a quote,
  lines in a row sharing one. `card.reason` and `card.expiry` are in italics. Every other line is
  as it is. A run in `code` keeps that mark alone inside bold or italics, as Telegram allows.
- **Labels.** `card.route`, `card.fees`, `card.check` and `card.reason` read "Route: …", "Fees:
  network ≈ …", "Check: …" and "Agent says: "…"", with a full-width colon in Chinese.
- **Buttons.** Confirm shows green (`success`) and Cancel red (`danger`), the lone Cancel too.
- **Plain text when refused.** A card or receipt Telegram answers with a 400 that it cannot parse
  goes once more as its plain text, with no parse mode and each link's address after its label.
- **Receipts keep what was confirmed.** A closed card version's receipt carries an optional
  summary: the card's header and the line after it, its action, drawn from the stored intent as
  the open card was, with the info of the assets they name. The header goes under a key of its
  own, `card.header.done`, with the same values: the action, the agent and the mode, with no
  waiting icon and no "Confirm", so the receipt never reads as a card that still waits. The summary
  shows the terms that ran: after a re-quote within tolerance at the tap, they are the new quote's,
  since the card version keeps the quote it confirmed at, not the one it first showed.
  `CardShowings.summary` draws it, and only Telegram asks for it: the relay beside each receipt it
  draws, and a press before a paper fill lands. `CardShowings.settled` draws none, so
  `intent/get`, `intent/list` and the settle message pay nothing for it. Telegram draws the
  summary above the receipt's line, which keeps its link, and removes the buttons. A card the
  engine no longer draws gives no summary, logged as `card.summary_undrawn` with its code, and the
  receipt shows alone. A lost lease and a stopped call still reject.

## Consequences

- The owner sees a card's action and its warnings at a glance, taps an address to copy it, and
  opens a transaction from a short link. After the tap, the message still says what was confirmed.
- Every other surface ignores the summary and draws card lines as plain text, as before.
- Drawing a receipt in Telegram reads the stored intent once more for its summary: the agent, the
  earlier card version, the client's label and the install's wallets.
- A receipt is three lines where it was one, well under Telegram's 4,096 characters.
- A message whose backticks span a value shows that value in `code` too, since the words open and
  close it.

## Alternatives

- **Read each filled-in line as Markdown.** A value would become markup from its text: a token
  named `[x](https://…)` would become a link. Rejected.
- **Mark values by wrapping them in markers in the text.** A value holding the marker would break
  the line. Rejected.
- **Keep the one-line receipt.** The owner loses what was confirmed the moment the card closes.
  Rejected.
- **Keep the summary in the Telegram card copy store.** It would need a store migration, and a
  copy kept before a restart or on another surface's answer would still lack it. Rejected: the
  engine draws it from the stored intent.
