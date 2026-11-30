# 0479. A four.meme launch card closes before four.meme's signature lapses

Status: Amended by 0480

Accepted by the lead on 2026-11-28: it follows from the owner's ruling in decision 0477 that the
card shows four.meme's own create call. The lead added the pin's handle, the upload's time and the
API's refusals on 2026-11-29, and 10 seconds for four.meme's clock, the first buy's rounding and
the close of every card version, the raise, the standing approval and the answer before the
upload ends on 2026-11-30.

## Context

Decision 0477 has four.meme's create call in hand before the card: the upload asks four.meme's
API for `createArg` and `signature`, and the card shows, and the simulation runs, that call. A
launch card lasts 10 minutes (spec 6, `defaults.cards`, `cardOtherExpiryS`).

What four.meme answered and the chain did on 2026-11-28, with a throwaway key:

- **The window.** `createArg` holds four.meme's server time in seconds, the answer's `serverTime`.
  On a BSC fork, TokenManager2's `createToken` took a recorded `createArg` with its block time set
  60, 61, 62, 65, 70, 75, 80, 85 and 89 seconds after that time, and reverted `Expired` at 90, 120,
  150, 180, 240, 300 and 600 seconds. An `Expired` revert costs about 79,500 gas.
- **The wallet.** The signature binds the wallet that logged in: the same call from another wallet
  reverts `SignatureVerifier: invalid signature`. Each answer names its own request id and runs
  once.
- **The pace.** After 11 answered create requests from this machine within about 7 minutes, the
  API answered `-1115 Too many create token requests`, and took requests again 3 minutes later.
- **The time to the card.** The upload's five requests answered within 0.3 to 0.4 s each, and the
  public config, read at the quote, within 0.7 to 1.2 s. A launch then builds, decodes and
  simulates before its card opens, a few seconds in all.
- **The first buy's change.** On a BSC fork on 2026-11-30, a create call with a first buy of 0.01
  BNB and no launch fee took 10000000000000000 wei and paid 4 wei back: the curve aligns the tokens
  it sells to whole gwei and returns what that rounds off, as its trades do (decision 0476). The
  launch simulation check, which held the wallet to exactly the fee and the first buy, refused it
  `other_amount`, so no four.meme launch with a first buy reached its card.
- **After the tap.** A confirmed intent whose confirmation runs out before it signs expires
  (`authorization_lapsed`, decision 0120), and the signer's grant ends with the card. A launch
  against a token pair signs an exact approval first, then the create call: an `Expired` create
  call leaves that approval standing on TokenManager2.

## Decision

- **The lapse.** A launcher may declare that its create call lapses: four.meme's lapses 90 seconds
  after the server time its `createArg` holds. The decoder reads that time from the call's bytes,
  and the decoded launch names when the call lapses. The host refuses a lapse already past, or one
  more than 100 seconds away, as `decode_mismatch` (`lapse_unread`): 90 seconds and 10 for
  four.meme's clock running ahead of the host's. The card's close and the queue's refusal still
  count from the lapse the call holds.
- **The card.** The card of a launch whose create call lapses expires at the earlier of its kind's
  expiry and the lapse less 20 seconds, which leave time for the wallet queue, both signatures,
  the sends and their blocks. The card's expiry line shows that time, and a warning line,
  `launch.warn.signatureLapses`, says the launchpad's signature lapses then and that a new start
  asks four.meme again.
- **Too late for a card.** A launch whose card would stay open less than 30 seconds ends
  `create_lapsing` before its card, with the owner's next step: start it again. The check runs
  after the build, again before the simulation of a launch followed late or after a stop, and
  again before its card opens, so a slow simulation never opens a card with less.
- **Every card version.** The stored intent's card rules carry the close, so every card version
  and every confirmation of the launch closes by the lapse less 20 seconds, a new one after a fee
  wait too. Where a new card would stay open less than 30 seconds, the launch ends
  `create_lapsing` with `notice.launchStopped` in the place of `notice.feeAboveCap`. A
  confirmation the wallet queue holds to its card's close expires, and the owner's notice names
  a launch.
- **After the card.** The confirmation and the signer's grant end with the card, as today, so
  nothing signs a create call within its last 20 seconds. An expired card ends the launch
  `expired`; the owner starts it again, which signs in and asks four.meme anew.
- **The raise.** The handle keeps the raise four.meme's public config published as it signed.
  The build refuses, as a typed build refusal a launcher may return (`raise_moved`), a signed raise
  more than 5% from the published one, or one at which the first buy gets less than the card's
  least; the launch ends before its card in its own words: start it again.
- **A standing approval.** A launch on any launchpad whose create call reverts, or whose cancel
  lands, after its token pair's approval landed tells the owner `notice.launchApprovalLeft`: the
  token and amount, the launchpad's spender, and that the agent can revoke it or a new launch sets
  it again. A launch whose create call was never signed after its approval names the same, and
  why: the launchpad's signature ran out with its card, or binference stopped.
- **The queue.** The wallet queue's check of a confirmed launch refuses a create call in its last
  20 seconds, so a queue held by another intent never signs one that may lapse in flight.
- **The handle.** The upload's handle, which the host stores with the launch and gives back to the
  build (`LaunchBuildRequest.pin`), holds four.meme's `createArg`, its signature, its request id
  and its server time, never the access token, and grows to at most 4 KiB as JSON. The build never
  keeps the create call in memory alone.
- **The upload's time.** A launcher may declare how long its upload takes, 1 to 30 seconds:
  four.meme's five requests answered within 2.6 s in all, so it declares 20 s, each request at most
  8 s. Other launchers keep the host's time. The upload, the build and the first follow run on a
  signal of their own, up to 120 seconds, past the proposal's answer: `intent/propose` answers
  once the launch waits for its pin, reaches its card or ends, or 15 seconds after it began,
  whichever comes first, well inside the protocol's 30-second call deadline. An engine stop ends
  an upload still running `upload_lost`, as before. The host signs at most one sign-in per
  upload.
- **The API's refusals.** An upload the launchpad's API refused for a reason the owner can act on
  answers that reason, and the launch ends `failed_check` before its card with words that name the
  next step: `upload_region` (this machine or its region; set `network.proxy`), `upload_busy` (too
  many requests, `-1115`; wait about 3 minutes), `upload_picture`, `upload_pair_closed` (a raise
  four.meme closed), `upload_settings` (a rate, a share, the dividend minimum or the label) and
  `upload_words`. A quote that reads four.meme's public config names `upload_region` and
  `upload_busy` the same way, and `pair_closed` for a raise four.meme has not opened. Any other
  refusal is a fault that names the API's words.
- **The first buy's change.** For a launchpad that declares `refundsRounding` on the chain
  (decision 0476), the launch simulation check lets the first buy spend up to 1 basis point of
  itself less, never more; the launch fee stays exact, and no other asset may change. The
  simulation stores what the wallet spent as measured. Other launchpads spend exactly the fee and
  the first buy.
- **Spec 6.** The card timer's row gains the launch whose create call lapses: at the lapse less 20
  seconds.

## Consequences

- The owner has about a minute to tap a four.meme launch card, from about 65 seconds when it
  opens; a Telegram card shows its expiry time.
- A launch with a token pair spends its approval and its create call within those 20 seconds; a
  queue held longer by another intent of the launch wallet lapses the confirmation before it
  signs.
- `LaunchBuild` or `DecodedLaunch` gains an optional lapse, the stored launch quote keeps it, and
  the state machine's card expiry reads it: a port, a document and a spec 6 change.
- New reasons, `lapse_unread` (a build mismatch), `create_lapsing`, `raise_moved`, `pair_closed`
  and the six `upload_*` refusals, each with English and Chinese words. The launcher port's build
  may answer a `LaunchBuildRefused`, as its pin answers a `LaunchUploadRefused`.
- four.meme's clock may run up to 10 seconds ahead of the host's; more reads as `lapse_unread`. A
  clock ahead shortens the owner's minute by as much, as the card closes by the call's own time.
- Flap, Genius.fun and Brew declare no lapse; their cards stay 10 minutes.

## Alternatives

- **A fresh create call each minute.** The engine would ask four.meme again before the lapse and
  open the next card version with the new call. Ten minutes would take ten requests a launch,
  past the pace four.meme took, and the card would change under the owner each minute.
- **The create request after the tap.** Decision 0477 refused it: the card would show
  binference's estimate, not four.meme's call, and a mismatch would end a launch the owner tapped.
- **The trade card's 60 seconds.** Owners can lengthen `cardTradeExpiryS`, and a slow simulation
  could open the card late, so a fixed length would not keep the card inside the window.
- **No four.meme launches.** Decision 0081 names four.meme among the v1 launchpads.
