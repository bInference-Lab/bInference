# @binference/fourmeme

## Purpose

The `fourmeme` launchpad. It trades the tokens still on four.meme's classic TokenManager2 curve,
read through TokenManagerHelper3, the contracts the registry lists for it, and tells the engine
which tokens those are, so a buy or a sell of a curve token goes to four.meme and nowhere else
(decision 0476).

- **Curve read.** `getTokenInfo(token)` on Helper3. A token either TokenManager holds that has not
  migrated is four.meme's, with the asset its curve trades against. A migrated token, and one
  neither manager holds, is off its curve.
- **Quote.** The token's standing first (Helper3's info, TokenManager2's template and status), then
  `tryBuy` or `trySell`. Only a plain or TaxToken9 token of TokenManager2 still trading, against
  BNB, USDT or USD1, with that asset. The venue works out a TaxToken9's curve tax, which Helper3
  leaves out, and names it, with an anti-sniper fee above the trading fee, as a buy's tax. A sale
  while that fee is above the trading fee is no route.
- **Build.** A buy is one `buyTokenAMAP` call with the exact funds and the host's minimum out, BNB
  as the call's value or a token after its exact approval. A sale sells the input aligned down to
  whole gwei after an exact approval, with the gross minimum that nets the host's minimum.
- **Decode.** TokenManager2 pays the caller, so the recipient is the draft's sender. Neither call
  carries a deadline, and both may spend up to 1 basis point of their input less, as the venue
  declares on each chain.
- **Price read.** For the price watcher, one `getTokenInfo(token)` read of Helper3 each block.
- **Launch feed.** TokenManager2's `TokenCreate`, `TokenPurchase`, `TradeStop` and `LiquidityAdded`,
  completed by reads of a launch's quote asset, tax and curve progress. A launch marks its quote
  asset unread, so the feed asks again when its completion did not read it.

## API

| Export                         | What it does                                                 |
| ------------------------------ | ------------------------------------------------------------ |
| `createFourmemeVenue`          | The `fourmeme` launchpad over each chain's RPC failover      |
| `fourmemeDeclaration`          | What the venue declares on given chains, without reading any |
| `FourmemeOptions`              | The chains the venue trades on, and who hears its refusals   |
| `FourmemeRefusal`, `QuoteMiss` | A refusal of a four.meme token's trade, and its reason       |
| `@binference/fourmeme/testing` | Recorded answers, a scripted failover and a venue over it    |

## Example

The composition root builds the venue from the registry's chain and the chain's RPC failover:

```ts
import { createFourmemeVenue } from "@binference/fourmeme";

const fourmeme = createFourmemeVenue({
  chains: [{ chain: bsc.ref, nativeAsset: bsc.nativeAsset, quoteTokens: [usdt, usd1], rpc }],
  onRefusal: ({ chain, token, reason }) =>
    logger.info("venue.quote_refused", { chain, assetId: token, reason }),
});
const host = createVenueHost({ venues: [fourmeme], chains, clock, callTimeoutMs: 5_000 });
```
