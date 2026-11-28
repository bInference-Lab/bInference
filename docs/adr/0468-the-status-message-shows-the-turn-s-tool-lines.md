# 0468. The status message shows the turn's tool lines

Status: Accepted

Accepted by the lead on 2026-11-28.

## Context

[Decision 0375](0375-the-status-message-shows-only-once-work-starts-with-a-fixed-label.md) shows
a fixed label, or the text the agent wrote before its latest tool, and no tool lines. On the
owner's install "bridge 8 USDC to my Solana wallet" took 16 seconds to its card, over four model
calls and four tools (addresses, token search, bridge quote, bridge). For those 16 seconds the
owner read "Working" and nothing else, so the turn looked stuck. The runtime already sends a
`chat/progress` line for each tool, written in the owner's language from the `turn.tool.*`
messages, such as "Getting a bridge quote…".

## Decision

It amends decision 0375's "What it shows".

- **Tool lines.** Under the label or the headline, the status message shows a line for each tool
  the turn started, oldest first: the `chat/progress` line in the owner's language, as plain text,
  cut to 120 characters. A line the same as the one before it adds nothing. Only the newest 8 show.
- **When it shows.** Unchanged: the first tool line shows the message at once; with no tool, the
  typing indicator alone, or the message 1.5 seconds after the first streamed reasoning.
- **Edits.** Unchanged: only when what it shows changes, at most once a second. A run of tools
  inside one second is one edit.
- **The partial mode** (decision 0376) and the rest of 0375 stand.

## Consequences

- The owner sees each step of a long turn as it starts, so a slow turn reads as work, not a stall.
- A turn with tools edits its status message once a second at most while new tools start, within
  the chat's pace; a plain answer still posts one message and no edit.
- The answer's draft still never shows in the status message.

## Alternatives

- **Keep the fixed label.** It says nothing for the 10 to 20 seconds a trade with four tools takes.
- **Show every tool line.** A turn of 30 tools would grow past a screen; the newest 8 show where it
  stands.
- **Show the tool's arguments.** They may hold outside text and addresses; the localized line names
  the step and takes only the values the runtime chose for it.
