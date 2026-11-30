# 0475. Telegram fast commands show their structure and link the views they relate to

Status: Accepted

Accepted by the lead on 2026-11-30, on the owner's choice of scope.

## Context

A fast command's reply goes to Telegram as plain text. Its headings read like every other line,
a command in its words shows with its backticks ("Run \`binference unlock\`"), and an address
cannot be tapped to copy. `/wallet` alone goes as HTML.

The views of the owner's money and safety are typed commands that never point at each other: to
go from `/status` to `/balance` and on to `/positions`, the owner types each. `/status` names a
rescue address that waits and `/limits` the looser limits that wait, and both send the owner to
the machine to cancel them, though the owner's chat cancels them from a notice now (decision
0474). `/help` is one list of 25 commands.

Decisions 0473 and 0474 draw cards and notices from the formatter's pieces, words apart from
values, so no value becomes markup from its text. Decision 0370's last rule left fast-command
replies to their own rendering.

## Decision

It amends decision 0370's last rule: fast-command replies are drawn with the same fixed tags, from
their messages' pieces.

- **Pieces.** A reply that holds a heading, a command in backticks or an address goes as lines of
  its messages' pieces, drawn as notices are: words between backticks in `code`, the full address
  of `address` in `code` (a shortened account stays plain), a value never markup. A heading is
  bold: `cmd.help.heading` and the `/help`
  group headings, `cmd.limits.heading`, `cmd.agents.heading`, `cmd.schedules.heading`,
  `cmd.positions.section` with the staking and in-transit headings, a P&L card's header,
  `cmd.status.summary`, and each wallet's `cmd.balance.wallet` line. Error replies go the same
  way, so their commands show in `code`. A reply with none of these stays plain text. A command
  such as `/positions` stays plain text in the words, so Telegram keeps it tappable. A reply
  Telegram cannot parse goes once more as its plain text.
- **Parts apart.** `/status` sets its parts apart with a blank line: the engine, safety, the
  agents, health; `/balance` each wallet and the totals; `/limits` the limits in effect, those
  that wait, and how its buttons work. `/limits` names its agent by name, as `/status` does, read
  through `agent/list`, and by its id only when that read fails. `/status`'s health line names
  only the counts above zero: "1 needs a look" alone, "2 signals failing" alone, both when both.
- **Buttons to related views.** Under `/status`, two rows: Balance, Positions, Auto orders, then
  Wallet, Limits, Model spend. Under `/balance`: Positions, Wallet. Under `/positions`: Balance,
  Auto orders. Under `/orders`: Positions, Balance. Each carries decision 0474's
  `bnf1:g:<command>`; a press sends that command's reply as new messages and the buttons stay.
  Labels are `cmd.go.*`, at most 16 characters in both languages.
- **Cancel where it waits.** `/status`'s line of a rescue address that waits gets "Cancel the
  change" in red above the views, `bnf1:p:r:<address>` as its notice carries it, and `/limits`
  "Cancel looser limits", `bnf1:p:l:<agent>`, above its halving buttons, kept after a halving. The
  press runs decision 0474's cancel. The lines say to tap the button, then name the machine's
  command as the second way; an address its data cannot carry gets no button, and the line names
  the machine's command alone.
- **`/help` in groups.** Four bold headings, Money, Safety, Agent and Settings, each fast command
  under one of them with its menu line.

## Consequences

- The owner scans a reply by its headings, copies an address or a command with a tap, and moves
  between the views of money and safety without typing.
- A cancel press removes only the row of the button pressed, read from the message's keyboard
  Telegram sends with the press: the views under `/status`, the halving buttons under `/limits`
  and a notice's other buttons stay. A press that comes without the keyboard removes every button
  of its message; the owner sends the command again for its buttons.
- A halving's edit of `/limits` goes as HTML too, through `editLines`.
- `/orders`, `/spend`, `/ai`, `/lang`, `/replies`, `/config` and `/skills` keep plain text.
- Every other surface keeps its own rendering.

## Alternatives

- **Keep plain text and drop the backticks from the words.** The console and the terminal show
  the same messages, and commands would no longer stand out anywhere. Rejected.
- **Read the reply's text as Markdown.** A value would become markup from its text. Rejected.
- **A menu of the views in each reply as typed commands.** The owner still types; a button is one
  tap. Rejected.
- **The cancel in a message of its own.** It splits the status the owner reads in one place.
  Rejected.
