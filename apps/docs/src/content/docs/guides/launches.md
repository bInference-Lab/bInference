---
title: Launch a token
description: Launch a token on Flap, four.meme, Genius.fun or Brew from a launch wallet, with a draft the agent writes and only you start.
---

binference can launch a token on four launchpads on BNB Smart Chain: Flap, four.meme, Genius.fun and
Brew.
Only you start a launch. The agent may draft one from your chat in Telegram, and nothing is
published until you press Start launch and confirm its card. binference takes no commission on any
launch.

A launch publishes its name, words and picture for good, so it runs only live: in paper mode a
launch is refused. Auto mode never launches.

## The launch wallet

Every launch runs from the agent's launch wallet: a small wallet of its own whose ceiling alone
allows the launchpads' create calls. Make it with your owner key:

```sh
binference wallet create --launch --label launch
```

Fund it from a wallet of your own. No other wallet of the agent can pay it, and it cannot be your
rescue address or a saved address, so a stolen engine key can lose only what it holds. A rescue
empties it like any other agent wallet. An agent has one launch wallet.

The launch wallet also runs the agent's live trades on a launch's own curve, such as a Genius.fun
token's.

The launchpad must be one of the agent's venues. Flap is by default; add four.meme, Genius.fun or
Brew with `binference limit set limits.venues=<the venues it has>,fourmeme`, or on the console's Limits
screen, which applies after 24 hours. `binference limit` and that screen show the venues the agent
has.

## Draft a launch in Telegram

1. In the bot's chat, tell the agent what to launch: the launchpad, the name and symbol, the
   description and links, what it pairs with, and the first buy. For Flap, four.meme or Brew, send
   the picture with that message.
2. The agent drafts the launch. The bot shows every line of the draft with the picture, and two
   buttons: **Start launch** and **Drop**. A draft lasts 10 minutes, and a newer draft replaces it.
3. Press **Start launch**. binference proposes the launch from your press, not the agent's.
4. The launch card follows, with every setting, the fees and the first buy. Confirm it, within 10
   minutes.

The console shows a draft but cannot start it: start it in Telegram. Neither the agent nor an MCP
client can propose a launch itself (`intent.owner_only`), and only one launch of an agent runs at a
time.

## Launch from the terminal

`binference launch` starts a launch of your own from the machine that runs binference, then shows
its card to confirm:

```sh
binference launch --venue flap --name "Moon Cat" --symbol MCAT --picture ./cat.png \
  --first-buy 0.1 --set buyTaxBps=300 --set sellTaxBps=300 --set taxRecipient=0x… --set taxDays=30
```

`--pair` names what the token pairs with, the chain's coin when left out, and each `--set` one of
the launchpad's settings. binference values a first buy in dollars for your per-trade and 24-hour
caps. Against a pair it has no USD price for, give your own value with `--first-buy-usd`, such as
`--first-buy-usd 250`: the caps count it, and the card says so. A draft the agent writes never
carries it, so a draft against such a pair with a first buy stops with `no_price`; start that
launch from the terminal instead.

## The launchpads

### Flap

- binference uploads the picture and words to Flap, then waits up to 5 minutes for Flap to pin them
  before the card opens. If Flap does not pin them in time, the launch stops with the
  [`launchStopped`](/reference/notices/#launchstopped) notice, and the picture and words may already
  be public.
- `tokenKind` picks the token: `taxed`, the default, or `plain`. Flap's vault and pool launches are
  not offered.
- A taxed token takes `buyTaxBps` and `sellTaxBps`, each 0 or 100 to 1,000 (1% to 10%) with some tax
  on one side, and `taxDays`, 1 to 36,500. Its tax can be split: `burnShareBps` is burned,
  `dividendShareBps` goes to holders as dividends and `liquidityShareBps` to the pool, each 0 unless
  you set it. What is left goes to `taxRecipient`, which you must name when something is left.
- Dividends need `dividendMinimum`, the least a holder must hold to earn them, from 10,000 tokens.
  They are paid in the pair unless `dividendToken` names `self`, the token itself, or a token of the
  chain in lower case, such as `cake`, that Flap can swap the pair into. The card shows it by its
  symbol, such as Cake.
- `antiFarmerHours`, up to 8,760, blocks dividend farming for that long after the launch, and must
  end at least a day before the tax does: a 2-day tax takes up to 24 hours, a 1-day tax none.
  `commissionReceiver` names an address of yours outside binference that gets a commission of the
  tax, which Flap sizes by the tax rate; binference takes none.
- A plain token has no tax: once it moves to PancakeSwap Infinity, its pool's trading fee goes to
  holders as dividends in the pair. It takes `dividendMinimum`, no tax setting and no share above 0.
- `saltLock` set to `true` locks the token's address before the create call, so no one can launch
  another token there first. Flap charges 0.01 BNB for it today, the launch fee on the card.
- `agentGate` set to `true` lets only holders of an Agent ID or a verified person trade the token on
  its curve, each buying at most 2% of the supply, until it moves to a pool. The card names the
  collection that counts them, which Flap must still allow when quoted. With a first buy, the launch
  wallet must be such a holder too.
- It pairs with BNB, USDT, USD1 or USDC, the pairs binference also trades Flap's curves against, as
  long as Flap still launches against the pair when quoted. Flap charges no launch fee but the
  address lock's.
- The first buy runs inside the create call with no minimum on chain. The simulation holds it to its
  minimum before the card, and the card warns you of it.
- A launch wallet made before these settings launches taxed tokens as before. A plain token or an
  address lock from it stops with `ceiling_lacks_call` until you run `binference ceiling set` with
  your owner key, which adds Flap's new calls.

A plain token with a lock and a first buy, from the terminal:

```sh
binference launch --venue flap --name "Moon Cat" --symbol MCAT --picture ./cat.png \
  --first-buy 0.1 --set tokenKind=plain --set dividendMinimum=10000 --set saltLock=true
```

### four.meme

- binference logs your launch wallet in to four.meme with one signature of four.meme's sign-in
  message, which your launch wallet's ceiling allows and nothing else does. It uploads the picture
  and words, and four.meme signs the create call for your launch wallet alone.
- four.meme's signature lasts 90 seconds, so its card closes 20 seconds before that, about a minute
  after it opens: confirm before the card expires. If less than 30 seconds would be left, the launch
  stops with `create_lapsing` before the card, and nothing is sent: start it again.
- Settings: a label (`label`: `meme`, `ai`, `defi`, `games`, `infra`, `deSci`, `social`, `depin`,
  `charity` or `others`), and the anti-sniper fee (`antiSniperFee`), which makes buys in the first
  blocks pay a high fee that falls block by block; your first buy pays none.
- A tax token takes a buy and a sell tax (`buyTaxBps`, `sellTaxBps`), each 1%, 3%, 5% or 10%, and
  splits it among `burnShareBps`, `dividendShareBps` (holders), `liquidityShareBps`,
  `recipientShareBps` (paid to `taxRecipient`, an address outside binference) and the
  `giggleCharityShareBps` and `binanceCharityShareBps` charity shares. The shares are whole
  percents that add up to 100%; leave out a share of 0. Holders share the dividend from
  `dividendMinimum` tokens held, a digit from 1 to 9 followed by at least four zeros, such as
  `100000`.
- It pairs with any raise four.meme's public config opens, such as BNB, USDT or USD1. A raise it has
  not opened stops with `pair_closed` before anything is uploaded. TokenManager2's launch fee is read
  when quoted.
- The first buy runs inside the create call with no minimum on chain. The simulation holds it to its
  minimum before the card, and the card warns you of it.
- When four.meme refuses an upload, the launch stops before its card with the reason and your next
  step: requests from your machine or region (`upload_region`; set `network.proxy`), too many
  launches from here (`upload_busy`; wait about 3 minutes), the picture (`upload_picture`), a raise
  it closed (`upload_pair_closed`), a setting (`upload_settings`), or a word or link
  (`upload_words`).
- four.meme signs the create call at the raise its public config publishes. A signed raise more than
  5% from the published one, or one at which the first buy gets less than the card shows, stops the
  launch before its card with `raise_moved`: start it again.
- With a token pair, an exact approval of TokenManager2 goes before the create call. If the create
  call then fails on chain, the notice names the approval that stands and its spender: ask your
  agent to revoke it, or a new launch sets it again.

### Genius.fun

- Genius.fun has no API for pictures: give a link to a picture you host, `ipfs://` or `https://`.
  binference never opens it.
- Name the creator fee recipient, the address that claims the creator's part of every trade's fee.
  It cannot be one of your agent wallets, since binference cannot claim those fees.
- It pairs with BNB, USDT or USDC. The launch fee is read from Genius.fun's contracts when quoted.
- The first buy keeps a minimum on chain.

### Brew

- The picture goes into the create call itself, so it must be small: the picture and words share
  2,048 bytes.
- The token starts in a pool with a 1% fee, its whole supply of 1,000,000,000 in one range, locked
  in Brew's locker. Its starting market cap is 8 BNB, 5,000 USDT or USDC, or else about $5,000 at
  binference's price of the pair, unless you name another.
- Name the pool fee recipient, or turn holder rewards on: the creator's part of the pool fees then
  buys the token and burns it, for good.
- It pairs with BNB, USDT, USDC, FDUSD, BTCB, ETH, Cake, slisBNB or USD1. The launch fee is read
  from Brew's contracts when quoted.
- Every Brew card warns that Brew's site says it is not available to U.S. citizens.

## When a launch stops

- [`launchStopped`](/reference/notices/#launchstopped): the launch ended before its card, such as
  when the pin did not come.
- [`launchNotSigned`](/reference/notices/#launchnotsigned): binference stopped after you confirmed
  but before it signed. No token was made.
- [`launchStepUnsent`](/reference/notices/#launchstepunsent): its address lock or its approval
  landed, but the create call was never signed. The notice names the lock's fee, which stays spent,
  and what the launchpad may still spend.

binference never signs a launch again after a stop. Propose it again if you still want it.

## See also

- [Commands](/reference/commands/) for `wallet create --launch`.
- [Auto orders and alerts](/guides/auto-orders/) for launch alerts.
- [Safety](/guides/safety/) for the ceiling.
