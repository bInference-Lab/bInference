# 0474. Telegram notices show their structure, answer their card and carry their buttons

Status: Accepted

Accepted by the lead on 2026-11-30, on the owner's choice of scope and of the Telegram cancel.

## Context

The outbox of decision 0133 sends each notice to Telegram as plain text. A command in a notice's
words shows with its backticks ("Run \`binference unlock\`"), and a late bridge's status page shows
as a bare address. A notice about an intent, such as a stuck or refused step, goes as a new
message, often far below the card it is about.

Three notices ask the owner to act at once: a new rescue address and a looser limit or send level
that waits ("Not you? Cancel now"). Rule 11 lets any surface brake, and the three cancels,
`safety/cancelRescueChange`, `limit/cancelPending` and `sendLevel/cancelPending`, take the
`confirm` scope and no owner key. The owner's chat holds `confirm` but did not run them: a notice
asked for a cancel the chat could not make. A low balance for network fees says "Add BNB." without
the address, and a skill to review points to `/skills` with no way to open it.

Decision 0473 drew cards from the formatter's pieces, words apart from values, so no value becomes
markup from its text. The cancel operations answer done when nothing waits, so a press on an old
notice cannot learn from them alone that its change is gone.

## Decision

It amends decision 0133: a notice goes to Telegram drawn from its pieces, as an answer to its
card, with the buttons it asks for. Every delivery rule of 0133 stays.

- **Pieces.** i18n writes each line of a notice as pieces (`writeNoticePieces`), a part as one
  value; the engine's `noticePieces` names each token as `noticeText` does, and `noticeText` stays
  their joined text. Telegram draws them as cards are drawn: words between backticks in `code`,
  the full addresses of `address` and `recipient` in `code` (a shortened account or hash stays
  plain), `explorerLink` and a late bridge's `statusUrl` as a link labelled "View on {host}" only
  when it is an `https:` or `http:` address, the agent's name
  before the notice in bold. The status page is labelled with its host, not the venue, since the
  words before it name the venue and the host shows where the tap goes. A notice splits as the
  agent's text does, at 4,096 characters; a message Telegram cannot parse goes once more as plain
  text. A value a message uses both bare and as a select would join the words, so it takes an
  argument of its own for the bare use: `notice.configChanged` names the keys a restart applies in
  `restartKeys`, and a notice stored without it fills it from `afterRestart`.
- **Under its card.** A notice about an intent answers the newest message of the intent's card in
  the owner's chat (`CardCopyStore.ofIntent`), with `allow_sending_without_reply`, from its first
  message only. Cards go to the chat itself, so a notice in an agent's topic answers none; nor does
  one whose card has no copy in the chat, or whose copies cannot be read
  (`telegram.notice_card_unread`).
- **Buttons.** A notice carries one row of buttons by its key, on its last message:
  `notice.rescueAddress` "Cancel the change", red; `notice.limitChange` with `pending: yes` "Cancel
  looser limits", red; `notice.sendLevel` with `pending: yes` "Cancel the change", red;
  `notice.lowGas` "Deposit address", which runs `/wallet`; `notice.skillProposed` and
  `notice.skillHeld` "Review", blue, which runs `/skills`. Labels are in both languages.
- **Callback data.** `bnf1:g:<command>:<agent>` runs a fast command that changes nothing
  (`wallet`, `skills`, `status`, `balance`, `positions`, `orders`, `limits`, `spend`, `help`) as
  if the owner typed it, for the agent the notice is about, not the one the chat talks to: a low
  balance of one agent's wallet shows that agent's deposit address. At most 7 + 16 + 1 + 40 = 64
  bytes. A notice that names no agent writes `bnf1:g:<command>`, for the chat's agent. Its reply
  goes as new messages and the notice keeps its button.
  `bnf1:p:r:<address>` cancels the new rescue address its notice named, by its account's address
  part, letters and digits only and at most 55 of them so the data fits 64 bytes (a 42-character
  EVM address takes 51, a 44-character Solana one 53); a notice whose address does not fit gets
  no button. `bnf1:p:l:<agent>` and `bnf1:p:s:<agent>` cancel the looser limits or the looser send
  level that wait. `x`, which a cancel might take, is the shell requests' kind (decision 0409).
  Only the fast commands' callback schema reads them.
- **The chat cancels.** `ownerChatOperations` gains the three cancels and `sendLevel/get`. A
  cancel press first reads whether the change still waits (`safety/status`, `limit/get` or
  `sendLevel/get`); a rescue cancel waits only while the waiting address's address part is the
  one its data names. When it waits, the cancel runs as the owner on Telegram, the press is answered
  with no words and the buttons go; the engine's own notice tells what was cancelled. When nothing
  waits, the press answers `telegram.notice.nothingWaits`; when another rescue address waits than
  the one its data names, `telegram.notice.otherWaits`, which says this button cancels only its own
  and `/status` shows the newer one; a refusal answers the error message of its code; each removes
  the buttons. A press acts for the owner's numeric id alone, as every button.

## Consequences

- The owner reads a notice as a card reads, finds it under the trade it is about, and brakes a
  change they did not make with one tap.
- A hijacked Telegram account can cancel a waiting change, as the Mini App's `confirm` scope
  already allows; it still cannot loosen anything.
- A press on an old rescue notice leaves a later rescue address waiting. A press on an old notice
  of looser limits or a looser send level cancels whatever of its kind waits now: cancelling is
  braking, so the worst it does is stop a change the owner may ask for again.
- `safety/cancelRescueChange` names no address, so a new rescue address set between a press's read
  of `safety/status` and its cancel is the one cancelled. The window is one call to the engine in
  the same process, and the cancel brakes, so the owner sets the address again.
- The cancel of a limit drops every looser limit of the agent that waits, as `limit/cancelPending`
  does; the label says so.
- A go press from a notice in a topic answers in the chat itself, since a press names no thread.
- Every other surface keeps writing notices with `noticeText`.

## Alternatives

- **Read the notice's text as Markdown.** A value would become markup from its text. Rejected.
- **Refuse a cancel in the engine when nothing waits.** A new error code on three operations that
  every surface calls, for a fact a read already gives. Rejected.
- **A rescue cancel that names no address.** A press on the notice of an address the owner
  cancelled would cancel the next address the owner set. Rejected.
- **The engine's cancel taking the address.** A change to an operation every surface calls, for a
  check the press makes with a read. Rejected.
- **Share the shell requests' `x` kind.** Two schemas would read one kind. Rejected.
- **A button that opens the console instead.** The console needs a public address the owner may
  not have, and the chat holds the scope already. Rejected.
