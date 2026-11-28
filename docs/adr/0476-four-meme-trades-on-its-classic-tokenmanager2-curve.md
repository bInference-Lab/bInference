# 0476. four.meme trades on its classic TokenManager2 curve

Status: Accepted

Accepted on 2026-11-28: the owner chose the scope (classic four.meme now, OpenFour later); the
lead wrote the details and ruled on the rounding refund, the sale's minimum, the curve tax, the
sale's alignment, the launch feed's logs, the anti-sniper window's sales, TaxToken8, the logged
refusals and the quote asset read again.

It amends ARCHITECTURE.md section 7, steps 3 and 5, for a venue that declares a rounding refund.

## Context

Decision 0081 names four.meme among the v1 launchpads, and its launches need its curve: the
creator's first buy and every later sale run there until the token migrates. four.meme runs two
systems on BNB Smart Chain. The classic one is TokenManager2 with the read helper
TokenManagerHelper3, documented for third parties in `four-meme-community/fourmeme-docs`
(read 2026-11-28 at `5f7f589b`) and four.meme's integration skill (`four-meme-ai` at
`3918818c`). OpenFour is a newer modular engine whose launch templates are contracts their
authors publish, so each template runs code no one at binference has read. Tokens of the first
TokenManager, made before 2024-09-05, trade on it with other calls; few are still on their curve.

What the chain showed on 2026-11-28, read on mainnet and run on a fork:

- **Placement.** Helper3's `getTokenInfo` names a token's version and manager, and answers zeros
  for a token neither manager holds, an OpenFour token among them. TokenManager2's `_tokenInfos`
  holds the token's `template`: its creator type in bits 10 to 15 (TaxToken 5, TaxToken8 8,
  TaxToken9 9) and X Mode in bit 16, whose buys need four.meme's signed arguments (revert `A`).
  Its `_tokenInfoEx1s` names an anti-sniper fee (`feeSetting > 0`), which falls block by block.
  Of 291 tokens bought in the blocks scanned, 23 plain tokens and 265 TaxToken9s were on their
  curve; none was a TaxToken8 or a TaxToken of creator type 5.
- **Whole gwei.** A buy's funds need no alignment: TokenManager2 aligns the tokens it buys down to
  whole gwei and pays back what that rounds off the funds. A buy of 0.01 BNB plus 1 wei spent 8 wei
  less than it sent; a 5 USDT buy left 8,613 base units of its approval unspent. A sale's token
  amount must be whole gwei, else it reverts `GW`.
- **The sale's minimum.** `sellToken` holds the curve's gross price, before its trading fee and
  any curve tax, to `minFunds`: a minimum 1 wei above what the seller nets passed, one 1 wei above
  the gross price reverted `Slippage`.
- **The curve tax.** A TaxToken9 takes its tax in the quote on the curve, at the token's own
  `feeRateBuy` and `feeRateSell`, in percent. A buy's funds pay the curve's price, its fee and its
  tax: `funds / (1 + fee + tax)` goes to the price. Helper3's `tryBuy` and `trySell` leave that tax
  out, though the docs say they take it: on a TaxToken9 with 1% each side, `tryBuy` named about 1%
  more tokens than the buy got and `trySell` 1% more than the sale paid. The docs name a
  TaxToken8's sell tax apart, as taken out of `trySell`'s answer, so a TaxToken8 may differ.
- **The anti-sniper fee.** A buy in a token's window pays it inside `tryBuy`'s fee. Whether a sale
  pays it, and whether `trySell` counts it, is unmeasured: no token was in its window to sell on a
  fork.
- **The launch's logs.** A launch writes `TokenCreate` and, for a first buy, `TokenPurchase`; no
  event names the asset the curve trades against.

The engine held every trade call to exactly its input: the build check on the decoded call and
the simulation check on the wallet's balance. Neither passes a call that pays back a few wei.

## Decision

- **The venue.** `fourmeme`: quotes, buys and sells of tokens on TokenManager2's curve, read
  through the registry's TokenManagerHelper3 by `eth_call` on the chain's RPC failover. Addresses
  come only from the registry.
- **What trades.** A token whose `getTokenInfo` names version 2 and the registry's TokenManager2,
  still trading on its curve (`status` 0, not migrated), plain or a TaxToken9, against the chain's
  coin or a quote token the composition root names (on BNB Smart Chain, USDT and USD1) and only
  with that asset. A version 1 token, a token on another manager, an OpenFour token, a migrated
  token (the pools route it), an X Mode token and any other creator type, TaxToken 5 and TaxToken8
  among them, are `no_route` with the reason (`unread_kind` for a creator type). A TaxToken8
  trades once one on a curve is measured on a fork both ways. A token either manager holds that
  has not migrated is the venue's in the curve read, so it never goes to the pools.
- **Quotes.** Helper3's `tryBuy` and `trySell`. The venue works out a TaxToken9's curve tax
  itself, as the contract takes it: a taxed buy is estimated again for the funds that buy,
  untaxed, what `funds / (1 + fee + tax)` buys, and a sale nets its gross price less its fee and
  its tax. Each quote names the curve tax on that side (decision 0181). A buy's quote of a token
  with an anti-sniper fee names the fee above the trading fee as the launch-window tax
  (`snipeTaxBps`, decision 0213), read at the latest block, which is never below what the next
  block takes. Its price impact leaves both out. A buy that would take the curve's last tokens is
  `no_route`.
- **The anti-sniper window's sales.** A sale of a token with an anti-sniper fee is `no_route`
  (`sniper_fee_sale`) while Helper3's estimate of a buy of the sale's gross price holds a fee above
  the trading fee, or fails. Once binference can launch a token with an anti-sniper fee on a fork,
  a sale in its window is measured there and this rule is decided again.
- **Refusals.** Each `no_route` of a four.meme token's trade goes to the venue's `onRefusal` with
  its reason, and the composition root logs it as `venue.quote_refused` with the chain, the token
  and the reason; the host and the protocol see `no_route` alone. A pair the venue does not trade
  and a token neither manager holds are not told.
- **Calls.** A buy spends the exact funds through `buyTokenAMAP(token, funds, minAmount)`, the coin
  as the call's value or a token after an exact approval of TokenManager2. A sale is
  `sellToken(0, token, amount, minFunds, 0, wallet)` after an exact approval of the token, with no
  router fee and the wallet as its fee recipient, which the ceiling binds. Both pay the calling
  wallet and take no deadline, so the chain declares `noDeadline` (decision 0180). The decoder
  reads only a call to the TokenManager2 the venue read for the token; any other is
  `unknown_call`.
- **Rounding refunds.** A venue may declare `refundsRounding` on a chain, as four.meme does; every
  other venue leaves it out. The venue host answers it (`VenueHost.refundsRounding`), and both
  checks read it there. For such a venue only, the build check passes a trade call that spends
  less than the input by at most 1 basis point of it (never more, never another asset), with its
  approval exactly what the call spends, and the simulation check passes a wallet that spends that
  much; the output still meets its minimum, and every other check stays exact. The ledger and the
  positions book what the receipts and balances measured, never the input; a paper fill still
  books its confirmed quote. A buy whose refund would pass 1 basis point is `no_route`.
- **The sale's alignment.** A sale sells its input aligned down to whole gwei; the rest stays in
  the wallet, within the rounding refund's 1 basis point. An input that aligns to nothing is
  `amount_too_small`, and one whose rest would pass 1 basis point `amount_unaligned`.
- **The sale's minimum.** The build sets `minFunds` to the least gross price that nets the host's
  minimum at the trading fee and the tax rates the quote read, rounded up; the quote's route
  carries those rates to the build. The decoder reports the least any gross price at or above that
  minimum nets at those rates, each fee and tax rounded down, from what the venue kept of the sale
  it built, as Genius.fun's decoder reads its memo; a sale it never built is `unknown_call`.
- **Launch feed.** TokenManager2's `TokenCreate`, `TokenPurchase`, `TradeStop` and
  `LiquidityAdded` feed the launch feed (decision 0254) through the chain's log endpoints and the
  shared log watch, as Flap's do: a `TokenCreate` is a launch, its transaction's buyers its
  insiders, a later `TradeStop` a sold-out curve and `LiquidityAdded` a graduation. Since no log
  names the quote asset or the tax, a launch names the coin and its completion reads them, with the
  curve's progress: a launch's completed facts may carry its `quoteAsset`, which takes the place of
  the one its logs named, and one of another chain is left out. Its logs mark the quote asset
  unread (`quoteUnread`): when its completion does not read it, from a failed answer or a launch
  past a read's first 50, the feed asks the completion again with each later read that has room,
  up to three such reads, at most 50 launches waiting, in memory only. The stored launch takes the
  quote asset the answer names.
- **Not served.** OpenFour, until its templates have a reviewed list; launches on four.meme.

## Consequences

- An owner can sell what a four.meme launch bought, and trade four.meme tokens on the curve from
  any wallet whose ceiling allows TokenManager2's trade calls.
- A wallet's ceiling gains TokenManager2's buy, sell and approval rules only through `ceiling set`
  with the owner key, read back, journaled and announced as any ceiling change. A new install's
  first wallet gets them, as four.meme is a core venue.
- Tokens bought before migration and sold after it route through the aggregators, as Flap's do.
- A trade on a declaring venue may leave up to 1 basis point of its input in the wallet; what it
  spent is what the ledger books.
- A raise of TokenManager2's trading fee or of a token's tax between the card and the block
  lowers what a sale nets by that raise, since its minimum holds the gross price and the executor
  reads no curve rates before it signs; reconcile's 1% alarm (`notice.fillDiffers`) tells the
  owner. The same owner can upgrade TokenManager2's proxy, so every trade is simulated before it is
  signed.
- A launch whose quote asset no read told yet names the coin until one does: a launch alert told
  before then judged its quote filter on the coin, and after three misses or a restart it keeps
  the coin.
- A token with an anti-sniper fee cannot be sold through binference in its window; the owner waits
  until the fee falls to the trading fee. A TaxToken8 is no route.
- Some older plain tokens refuse transfers between holders while on their curve, so the risk
  step's round trip blocks their buys as a transfer refusal.
- A buy for USDT or USD1 leaves up to 1 basis point of its approval standing on TokenManager2: the
  part the rounding refund paid back. The next trade's exact approval replaces it.
- A sale of an amount that is no whole gwei leaves under 1 gwei of the token in the wallet, which no
  later sale on the curve can sell alone.
- A refusal's reason reaches the log, not the owner's card: the owner sees no route.

## Alternatives

- **OpenFour now.** Each template is a third-party contract; serving one means reading its code.
- **The first TokenManager too.** Its calls and errors differ, and almost every token it made has
  migrated, where the aggregators already trade it.
- **four.meme's API for quotes.** The API refuses some regions and is not the chain; Helper3 is.
- **Buys of a fixed token amount.** `buyToken` spends exactly its cost only while nothing trades
  before it; a lower price pays back the difference, a higher one reverts.
- **The sale's minimum as the net.** The call would guarantee less than the card shows by the fee
  and the tax.
- **Helper3's estimates as they are.** A TaxToken9's quotes would name 1% more than the trade gets.
