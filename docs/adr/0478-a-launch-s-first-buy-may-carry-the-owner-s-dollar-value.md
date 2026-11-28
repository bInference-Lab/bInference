# 0478. A launch's first buy may carry the owner's dollar value

Status: Accepted

Accepted on 2026-11-28: the owner chose to allow any pair a launchpad offers, with the owner's
value for one binference cannot price; the lead wrote the details.

## Context

four.meme publishes 175 raise tokens, 155 of them open (read 2026-11-28): BNB, USDT and USD1, and
many meme and stock tokens. Flap's Portal takes quote tokens beyond the coin. binference values a
launch's first buy in dollars to judge the per-trade and 24-hour caps; its prices cover the chain's
coin and the stablecoins (decision 0059), so a first buy in any other token is refused `no_price`.
Only the owner starts a launch (decision 0236).

## Decision

- **The owner's value.** A launch request may name `firstBuyUsdMicros`, the owner's dollar value
  of its first buy, in micro-dollars as the limits take dollars, above 0 and with a first buy
  alone. It counts only when binference has no price for the pair at the proposal, an outage
  included; with a price, binference's value counts and the card shows it. The policy judges the per-trade and 24-hour caps with the
  value that counts, and the 24-hour cap keeps it as it keeps any confirmed outflow (decision 0136).
- **The card.** A first buy valued by the owner says so on its card beside the amount in the pair.
- **The recheck.** The wallet queue's recheck counts the owner's value only when the launch's
  quote kept it, which is when its card showed it. A launch whose card showed binference's price
  and whose pair has no price at the recheck is `no_price`.
- **Refusal.** A first buy against a pair binference cannot price and no `firstBuyUsdMicros` is
  `no_price`. Its words stay those of every kind; a launch surface adds the next step: start the
  launch in the terminal with the owner's value.
- **Which pairs.** Each launchpad offers the pairs its own contracts or API publish: four.meme its
  open raise tokens, Flap the quote tokens its Portal takes. A launch with no first buy needs no
  value: its fee is in the chain's coin.
- **Scope.** Launches alone. A trade still needs binference's price.

## Consequences

- An owner can launch against any pair a launchpad offers.
- An owner who understates the value spends more than the caps would allow at its real price. The
  owner starts every launch, so the number is the owner's own; the card shows it.
- Agent and MCP proposals never carry it: they cannot start a launch.

## Alternatives

- **Priced pairs only.** Safe, but leaves most of four.meme's pairs out.
- **Price the pair by an aggregator quote.** One trade moves a thin meme token's quote, and the
  quote differs from what the first buy pays on the new curve; the owner's own number is plainer.
