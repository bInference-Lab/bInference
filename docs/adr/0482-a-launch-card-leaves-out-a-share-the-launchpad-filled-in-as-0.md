# 0482. A launch card leaves out a share the launchpad filled in as 0

Status: Accepted

Accepted by the lead on 2026-11-30, from the card of the first live Flap launch.

## Context

A launch's quote keeps every launchpad setting with its default filled in, and its card drew one
line per setting (decision 0235). Flap's three shares of a tax default to 0 (decision 0480), so the
card of a plain token, which has no tax, read "Burned from the tax: 0.00%", "Paid to holders as
dividends from the tax: 0.00%" and "Added to the pool's liquidity from the tax: 0.00%". A taxed
token whose owner set no burned or liquidity share showed the same lines. Decision 0480 said every
Flap card shows its three shares, each 0 when not set.

## Decision

A launch card, and a launch draft, draws no line for a percent setting at 0 that the launch's
request did not give: the launchpad filled it in, so it tells the owner nothing they chose. A
percent the request gave, 0 or not, and one the launchpad worked out above 0, keep their lines.
Every other setting keeps its line, a flag that is off and a choice at its default too. The quote,
the terms hash and the create call's checks keep every setting as before; only the drawing
changes. This amends decision 0480.

## Consequences

- A plain Flap token's card shows no tax line. A taxed token's shows the shares its owner set and
  any share above 0.
- four.meme's shares have no default, so its cards were already so.
- A launchpad that fills a percent with a default above 0 still shows it.

## Alternatives

- **No default for Flap's shares**, as four.meme declares them. Rejected: it changes the settings
  Flap's decoder reads back from a create call and the build checks compare them with, a change
  to the money path for a change to a drawing.
- **Hide every setting at its default**: a card would no longer say a token is taxed, that its
  address is not locked or that no holder gate holds the curve. Rejected.
