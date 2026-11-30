# @binference/fourmeme

The four.meme launchpad: quotes, buys and sells of tokens on four.meme's classic TokenManager2
bonding curve, the launch feed's reading of its launches, and launches through four.meme's API.

The root [AGENTS.md](../../AGENTS.md) and [the plugin SDK's rules](../../packages/plugin-sdk/AGENTS.md)
apply here. Rules for this plugin (decision 0476):

- It imports `@binference/plugin-sdk`, viem and zod; its fork tests also import
  `@binference/chain-evm/fork`. The package graph enforces it.
- TokenManager2 and TokenManagerHelper3 come only from the registry: the venue declares them by
  name. Every read is an `eth_call` through the chain's RPC failover, which the composition root
  gives.
- `src/manager/` is the one folder that knows four.meme's ABIs and reads them. `getTokenInfo`
  answers zeros for a token neither manager holds; any other revert of a read, or an answer
  outside its shape, throws, so a token whose place is in doubt never counts as off its curve.
  Only Helper3's estimates may revert quietly: the quote names why, by TokenManager2's documented
  reason when it gives one (`manager-refusals.ts`).
- The venue trades only a token Helper3 names version 2 and the registry's TokenManager2, still
  trading (`status` 0, not migrated), of a plain or TaxToken9 kind, against the coin or a quote
  token the composition root names, with that asset. A first TokenManager token, another
  manager's, a migrated one, an X Mode token, another creator type (TaxToken 5 and TaxToken8 among
  them, until one is measured on a curve) and another pair are `no_route`, each with its reason
  (`QuoteMiss`), which `onRefusal` hears for every four.meme token. A token either manager holds
  and that has not migrated is the venue's in the curve read, so it never goes to the pools.
- Quotes come from Helper3's `tryBuy` and `trySell`, which leave a TaxToken9's curve tax out. The
  venue works it out from the token's `feeRateBuy` and `feeRateSell` as TokenManager2 takes it: a
  buy's funds pay the curve's price, its fee and its tax, `funds / (1 + fee + tax)` on the price,
  so a taxed buy is estimated again for the funds that buy that untaxed; a sale nets its gross
  price less its fee and its tax. A buy's quote names the curve tax and, for a token with an
  anti-sniper fee (`_tokenInfoEx1s`), the fee above the trading fee as its tax, that fee apart as
  `snipeTaxBps`; its price impact leaves both out. A sale while that fee is above the trading fee,
  by Helper3's estimate of a buy of the sale's gross price, is `no_route` (`sniper_fee_sale`).
- TokenManager2 trades tokens in whole gwei. A buy pays back what aligning its tokens rounds off
  its funds, and a sale sells its input aligned down, the rest staying in the wallet, so the venue
  declares `refundsRounding`: the host lets a call spend up to 1 basis point of its input less. A
  buy whose refund would pass that, and a sale whose unsold rest would, are `no_route`.
- The trade calls are `buyTokenAMAP(token, funds, minAmount)` and
  `sellToken(0, token, amount, minFunds, 0, wallet)`. Both pay the calling wallet and take no
  deadline, so each chain declares `noDeadline` (decision 0180); the sale names the wallet as its
  router fee's recipient, which its ceiling binds. A token input, a sale's token or a buy's quote
  token, gets an exact approval of TokenManager2 first: exactly what the call spends.
- `sellToken` holds the curve's gross price, before its fee and tax, to `minFunds`. The build sets
  it to the least gross price that nets the host's minimum at the rates its quote read, which the
  quote's route carries; the decoder reads back the least any gross price at or above it nets at
  those rates, every fee and tax rounding down, from what the venue kept of each sale it built. A
  buy's calldata names no quote asset: the decoder takes the one the venue read for the token. A
  call it never built or read, or one to another contract than the TokenManager2 it read, is
  `unknown_call`. It keeps 512 of each, the oldest dropped first.
- The price read is one `getTokenInfo` of Helper3: its `lastPrice` over 10^18, `replan` once the
  token migrates, moves manager or trades against another asset.
- The launch reading (decision 0254) reads TokenManager2's events alone: a `TokenCreate` it wrote
  is a launch, the same transaction's `TokenPurchase` buyers its insiders; a later `TradeStop` is a
  sold-out curve and `LiquidityAdded` a graduation. Its logs name neither the quote asset nor the
  tax, so a launch names the coin, marks its quote asset unread (`quoteUnread`), and its
  completion reads both, with its curve's progress.
- The launcher (decisions 0477 and 0479) lives in `src/launch/` and talks to four.meme's API only
  through `fourmeme-api.ts`: the public config at the quote; the nonce, the one sign-in the host's
  capability signs, the login, the picture and the create request at the upload. The access token
  stays in the upload's call: never stored, logged or kept in the pin's handle, which holds the
  signed `createArg`, its signature, its request id, its server time and the raise the public config
  published. Each refusal the owner can act on answers its `upload_*` reason, by the API's code
  where it has one and its words else; any other is a fault with the API's words.
- `src/manager/create-arg.ts` reads `createArg` from its bytes alone and refuses trailing bytes, a
  word the recorded answers left at 0, and a template bit none of them set. The build checks the
  arguments against the handle and the raise against `_templates`, runs the create call unsent and
  names the token TokenManager2's `TokenCreate` names; the decoder takes that token, the pair, the
  label and the picture's address from what the build kept, the oldest of 512 dropped first, and
  checks the draft's bytes against the handle again. The build answers `{ refused: "raise_moved" }`
  for a raise four.meme signed more than 5% from the one it published, or at which the first buy
  (at the arguments' own raise, which can differ from the config the quote read) gets less than the
  card's least.
- `createToken` is a launch wallet's alone (`onlyWallet: "launch"`), and its first buy carries no
  minimum on chain (decision 0270): the coin's create call pays the launch fee and the first buy as
  its value, a token's an exact approval of TokenManager2 first.
- Unit tests use the answers recorded in `src/testing/`, never the network; an answer a test
  constructs says so. The API fake throws on any other URL. The fork tests in `src/fork/` trade
  live curve tokens and run in the fork suite; the launch's fork test asks four.meme's live API
  only when `BINFERENCE_FOURMEME_LIVE=1`, which no CI job sets.
