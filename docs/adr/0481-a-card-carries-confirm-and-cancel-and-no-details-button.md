# 0481. A card carries Confirm and Cancel, and no Details button

Status: Accepted

Accepted by the lead on 2026-11-30, on the owner's word to close the leftovers of decisions 0473 to 0475.

## Context

Spec 4 (decision 0096) drew a third card button, Details, beside Confirm and Cancel, and gave it the
callback decision `d`. It never said what Details shows. No surface ever drew it: the Telegram bot,
the console and the terminal show Confirm and Cancel only, and no message holds its words. The
bot's callback schema still read `bnf1:c:d:<ref>`, and the press handler dropped it.

Since decision 0473 a card shows every term the owner decides on: the action and its amounts, the
route, the fees, the simulation's check, the warnings, the agent's reason and the expiry. The
console and the terminal draw the same lines.

## Decision

A card has two buttons, Confirm and Cancel. Its callback data carries `y` or `n`; the card callback
schema refuses `d` as it refuses any data a button never carries. Spec 4 section 2, its swap card
and section 3's button rule drop Details. This amends spec 4 (decision 0096).

## Consequences

- One path less in a press: a parsed card callback is always a decision to store.
- No message a bot already sent breaks, since no button ever carried `d`.
- A button that shows more than the card would be a new decision: what it shows, on which surfaces,
  and its own callback code.

## Alternatives

- Build Details as a second message with the card's raw terms (contract addresses, the terms hash,
  each route step). The card already holds what the owner decides on; raw terms help a developer,
  who reads them through `intent/get`.
- Keep the code and the spec as they were. The spec would keep promising a button no surface
  draws, and the schema would keep reading data no button sends.
