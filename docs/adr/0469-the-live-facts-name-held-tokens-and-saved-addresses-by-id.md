# 0469. The live facts name held tokens and saved addresses by id

Status: Accepted

Accepted by the lead on 2026-11-28.

## Context

On the owner's install "bridge 8 USDC to my Solana wallet" took 16 seconds to its card. The turn
made four model calls in a row, 1.7 to 4.7 seconds each, for `addresses`, `token_search`,
`bridge_quote` and `bridge`. The first two only looked up what binference already knew: the entry
id of the saved address the owner named, and the asset id of a token the agent held. The live
facts after each call's history listed the balances by symbol with no asset id, and no saved
address at all, so the model had to ask. Each extra call costs a whole model round trip, which no
cache shortens.

## Decision

- **Held tokens.** The live facts name each balance with its asset id, as `bridge`, `send` and the
  trade tools take a token: at most 20 balances, then how many more `portfolio` reads. A token the
  registry does not list keeps its rule: named by its short address, never its symbol.
- **Saved addresses.** `facts/get` answers the owner's saved addresses for the agent, oldest first,
  at most 20, each by its entry id, the owner's label and the chain it is paid on, with
  `moreAddresses` when the book holds more (protocol additions, optional). The runtime names them
  in the live facts; no raw address goes with them. Labels are the owner's words, so nothing in
  them is outside content.
- **Instructions.** The agent takes a held token by the asset id and a saved address by the entry
  id the facts name, instead of calling `token_search` or `addresses` for them, makes reads that do
  not depend on each other in one step, and proposes as soon as it has what the proposal needs.
- **Same reads.** The addresses come from the agent's settings `facts/get` already reads: no new
  read, and the facts are read as before, at the turn's first call and after a batch that wrote.

## Consequences

- A send or a bridge to a saved address with a held token can reach its card on the turn's first
  model call; the measured bridge drops two model calls, about 6 seconds.
- Each model call's tail grows by one line of addresses and the asset ids of the balances, a few
  hundred characters for a typical agent. The tail is never cached, so these tokens are paid on
  each call.
- The engine still checks every entry and token a proposal names; the facts only save the lookups.

## Alternatives

- **A second read beside `facts/get`.** `address/list` in parallel adds a call each time the facts
  are read, for data the facts handler already holds.
- **Put the facts in the stable prefix.** The prefix is cached; balances change from turn to turn
  and would break the cache each time.
- **Leave it to the model.** It already had the tools; the measured turn shows it uses them one at
  a time.
