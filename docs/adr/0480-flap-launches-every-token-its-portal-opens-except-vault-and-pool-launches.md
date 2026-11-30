# 0480. Flap launches every token its Portal opens, except vault and pool launches

Status: Amended by 0482

Accepted on 2026-11-28: the owner asked for every option Flap offers and chose to leave vault
launches out for now; the lead wrote the details. The builder added what the chain showed on
2026-11-30.

## Context

[Decision 0271](0271-flap-launches-tax-tokens-through-the-portal-with-a-salt-found-off-line.md)
launches Tax Token V3 tokens through `newTokenV6` with a buy and sell tax, a tax recipient, a
burned share and a tax length, and writes no dividend or liquidity share, no anti-farmer wait, no
extension and no commission receiver. Flap's launch guide (read 2026-11-28) and the Portal on BNB
Smart Chain (v5.27.2, read 2026-11-30) open more:

- non-tax tokens through `newTokenV7` (`TOKEN_V3_PERMIT`, address ending `8888` from the Standard
  Token V3 implementation), which migrate to PancakeSwap Infinity CL and share their pool's fee
  with holders through one `DIVIDEND` slot, the only one the Portal takes today, paid in the pair;
- for tax tokens, a split of the tax across the recipient, burning, liquidity and dividends to
  holders, summing to 10,000; a dividend minimum of at least 10,000 tokens; a dividend token (the
  pair, the token itself, or another token Flap's SwapRegistry can swap the pair into); an
  anti-farmer wait of at most 365 days that must end at least a day before the tax does
  (`TaxDurationTooShort` otherwise: on 2026-11-30 a 2-day tax took 24 hours and not 25, a 30-day
  tax 696 hours and not 697, a 1-day tax no wait); a commission receiver. Against a token pair the
  dividend token must be named, even with no dividend share;
- a salt lock (`lockSalt`, `SALT_LOCK_FEE()` 0.01 BNB) so no one launches another token at the
  address first;
- an Agent ID gate extension: only holders of a collection the Portal whitelists trade on the
  curve, each buying at most 2% of the supply, the first buy included. The guide's example, SPACE
  ID Agent ID, is not whitelisted; the Portal whitelists Agent or Real Person, a collection that
  counts a wallet's SPACE ID Agent ID and Binance Account Bound Token, and every gated launch on
  Flap in three weeks named it, in the extension array form Flap's site writes;
- any quote token the Portal's `getQuoteTokenConfiguration` enables and `quoteTokenCreationDisabled`
  does not stop, such as USDC beside USDT and USD1;
- vault launches through VaultPortal, whose factories anyone may publish, and Pool Launch, open
  only to factories Flap has audited.

## Decision

- **Token kinds.** `tokenKind` is `taxed` (the default) or `plain`. Tax tokens go through
  `newTokenV6` as decision 0271 builds them; plain tokens through `newTokenV7` with the one
  `DIVIDEND` slot, the pair as its dividend token and its dividend minimum, and no tax, anti-farmer
  wait or commission. The venue declares `newTokenV7` and `lockSalt` as launch wallet calls.
- **The calls a launch makes.** The `Launcher` port gains an optional `launchCallsFor`: the launch
  wallet calls a launch with given settings makes, among those its venue declares. Flap names
  `newTokenV6` for a taxed token, `newTokenV7` for a plain one, and `lockSalt` only with `saltLock`
  on. The check before the upload holds the launch wallet's ceiling to those alone; a launchpad
  that names none, or an answer the host cannot read, is held to every call it declares, as before.
- **Tax token settings.** Beside 0271's: `dividendShareBps`, `liquidityShareBps`, the recipient's
  share as what is left after them and `burnShareBps`; `dividendMinimum` in whole tokens (10,000 to
  the supply), required with a dividend share and for a plain token; `dividendToken`, `self` or a
  registry token's symbol in lower case, the pair when left out, which the card, the draft and
  `launchpad/list` show by the symbol as the registry writes it (`USDT`, `Cake`) through a new
  optional `choiceLabels` on a launch setting, so clients that do not read it keep working;
  `antiFarmerHours` (1 to 8,760, ending at least a day before the tax); `commissionReceiver`, an
  outside-only account. A tax recipient is required when its share is above 0; named with none
  left, it is written as decision 0271 writes it and gets nothing. Each share defaults to 0, so a
  request that sends a share of 0, as 0271's requests send `burnShareBps`, is the same launch as
  one that leaves it out, and requests in 0271's shape keep working. Every wait and token a
  launch leaves out is none, so each is optional with a least value of 1. An account setting that
  names the zero address is `zero_address`.
- **Refusals before anything is stored.** The launcher's settings check names the owner's next step
  (decision 0284): `tax_needed`, `tax_unused`, `shares_over`, `dividend_minimum_needed`,
  `dividend_unused` and `anti_farmer_too_long` beside `recipient_needed`,
  each its own `intent.launch_*` error in English and Chinese.
- **The quote.** The pair is the coin or a quote token the composition root names for Flap's
  curves (USDT, USD1 and USDC on BNB Smart Chain), so every token a launch makes can be sold,
  priced and held to auto orders on its curve; the Portal must enable it and not have stopped
  launches against it at the quote, the coin included. Another pair is `pair_refused`, with words
  naming what to launch against. A dividend token other than the pair or the token itself must be
  one the SwapRegistry swaps the pair into and has not blacklisted (`dividend_token_refused`). A
  gated launch takes the registry's gate collection, Agent or Real Person, while the Portal's
  `nftWhitelisted` holds for it at the quote (`gate_unavailable` once Flap removes it), the one
  setting the quote works out (`agentGateCollection`); with a first buy, the launch wallet must hold
  it (`gate_not_held`). The gate caps each wallet's buys at 2% of the supply, first buy included,
  and pays the rest back: the dry run measures what the create call keeps of the first buy, and a
  launch it would cap is `first_buy_capped` before any upload, naming the most a first buy can spend
  (the `LaunchQuote` port gains `firstBuyMost`; the engine refuses, never shrinking the owner's
  amount). A dry run that reverts is `dry_run_failed`, no longer a fault.
- **The salt lock.** `saltLock`, off by default: on, the launch locks its salt for its token's
  version from the launch wallet as a step before any approval and the create call, paying the
  `SALT_LOCK_FEE` the quote read as the launch fee, which the card's fee line shows and the caps
  count. The `Launcher` port gains `decodeLaunchLock`, which reads a lock back as the token it
  reserves and its fee alone, and `lockSetting`, the flag the lock answers to: the host reads that
  flag from the plan holding a lock or not, and no create call's decoded settings may name it. The
  host's build checks take at most one lock first, hold it to a registry contract and the build's
  token, and hold the fee to one split: the lock pays the whole quoted fee and the create call
  none, the create call's value its coin first buy. Both steps run in the simulation before the
  card, so nothing is checked again between the lock and the create call; a create call that fails
  after its lock landed is rare, and then its receipt (`receipt.launchFailed`) and its notice
  (`notice.launchFailedPartWay`, or `notice.launchStepUnsent` for a stop before it was signed) say
  the lock fee stays spent with the network fee, and the lock's fee and gas leave the coin's
  position as a departure (decision 0127). One notice tells one stop, whatever landed before the
  create call: `notice.launchFailedPartWay` names how the create call failed (reverted, cancelled
  or dropped), the lock fee and the approval that stands with its spender, in place of decision
  0479's `notice.launchApprovalLeft`, which named the approval alone.
- **The gate.** `agentGate`, off by default: on, the create call carries the gate in Flap's
  extension array form. The card names who may trade plainly, holders of an Agent ID or a verified
  person, beside the collection's address.
- **The decoder.** A call is Flap's only when the venue would write the same bytes for what it
  reads, read again as a request's settings, for each kind and for `lockSalt`, so every fixed value
  and every setting the launcher does not write is refused.
- **Not served.** VaultPortal launches, until a reviewed list of factories exists, and Pool Launch.
- **Amends** decision 0271: what every launch writes and its "no commission"; decision 0284:
  its lists of refusals gain those above; and decision 0479: a create call that fails after its
  approval landed tells `notice.launchFailedPartWay`.

## Consequences

- An owner can launch every token kind Flap's own site launches, but vault ones.
- A launch wallet whose ceiling holds `newTokenV6` alone, as one written before this decision,
  launches a taxed token with no change. A plain token or a salt lock from it is
  `ceiling_lacks_call` before any upload, whose words name `ceiling set` with the owner key, which
  adds `newTokenV7` and `lockSalt`.
- Every Flap card shows its token kind, its three shares of the tax, its lock and its gate, each 0
  or off when not set.
- A salt lock is a second signed step: the crash suite kills a locked launch between its lock and
  its create call, once the create call is signed, and once it is sent.
- Known limit: a create call dropped after its lock landed takes the lock fee out of the coin's
  position at once; should that create call land late after all, the late booking counts the fee
  again, so the position shows it twice.
- A commission names the owner's own account; binference still takes none.
- The registry lists Flap's SwapRegistry and the one gate collection the Portal whitelists, read
  on chain 2026-11-30 and cited to Flap's Agent ID gate page. A collection Flap whitelists later
  needs a registry change.

## Alternatives

- **Vault launches by whitelisted factories.** The owner left them out: a vault's code decides
  where the tax goes.
- **Keep tax tokens only.** The owner asked for every option.
- **The gate's collection as a setting the owner names.** The Portal takes only whitelisted ones,
  and only Agent or Real Person is today, so the registry names it and the quote checks it.
- **The lock's fee as a setting of its own.** The launch fee already reaches the card, the caps and
  the ledger as a launch's coin cost.
