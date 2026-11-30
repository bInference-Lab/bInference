# 0477. A four.meme launch signs in at its upload, and its card shows four.meme's create call

Status: Accepted

Accepted on 2026-11-28: the owner chose to sign in at the upload, before the card, and allowed
recorded answers from four.meme's API with a throwaway key; the lead wrote the details.

## Context

four.meme makes a token only from arguments its own API signs (create guide, read 2026-11-28):
the creator's wallet asks for a nonce, signs the message `You are sign in Meme {nonce}`, logs in
for an access token, uploads the picture, and asks for the create call's `createArg` and
`signature`, which TokenManager2's `createToken` checks against four.meme's signer. The picture must
be uploaded to four.meme; outside links are refused.

four.meme's API answered `nonce/generate` on 2026-11-28 with `{"code": 0, "msg": "success",
"data": "<nonce>"}`, its code the number 0 where the guide shows the text `"0"`. For each of 15
fresh addresses the nonce was six decimal digits, and the same address got the same nonce again.

The signer has signed transactions only: no personal message, no typed data. Privy's policy engine
reads a `personal_sign` message's decoded `content` with string operators (`eq`, `starts_with`,
`contains`, `ends_with`, `in`) and its `byte_length` with numeric ones, and matches no pattern
("Policies", docs.privy.io): it can hold the prefix and a byte bound, not the nonce's characters.
A message no rule allows is denied. The engine uploads a launch's picture and builds its create
call before the card, so the card shows, and the simulation proves, the exact bytes the owner
confirms (decisions 0234, 0235). A sign-in only after the tap would leave the card without
four.meme's create call.

## Decision

- **When it signs in.** At a four.meme launch's upload, after the owner starts it and before its
  card, as Flap's upload runs: the nonce, the sign-in, the login, the picture's upload and the
  create request with the card's settings, all from the launch wallet's address. The access token
  lives in memory for that launch alone; it is never stored, logged or shown.
- **The one message.** The registry holds each launchpad's sign-in template on its chain:
  four.meme's on BSC is `You are sign in Meme`, a space, then a nonce of one to six ASCII digits. The
  signer gets the templates in its settings and signs a personal message, as rule 4's one
  exception, only from a launch wallet, for a named launch intent, and only when the message fits
  its launchpad's template byte for byte, as the UTF-8 `personal_sign` body Privy's SDK sends. Any
  other message, body or wallet is refused. The signer cannot read an intent's state: the engine
  binds each sign-in to one launch, its launch wallet and its launchpad, hands it to that
  launchpad's upload alone, and reads the launch again before each signature, signing nothing once
  it is no longer a live launch uploading. A launch wallet's Privy policy gains one `personal_sign`
  rule per template, the prefix and the same byte bound (27 bytes for four.meme's); no other
  wallet's policy allows any message; the read-back refuses a looser bound or another message
  rule, and Privy's signature must recover to the launch wallet before the engine uses it. A
  sign-in custody or the signer refused ends the launch `sign_in_refused`, a message no template
  fits `sign_in_unfit`, one a custodian that signs none was asked `sign_in_unsupported`, and one
  with no answer `sign_in_failed`, all before the card, each with the owner's next step.
- **The create call.** `createToken(createArg, signature)` from the launch wallet, paying the
  launch fee read from TokenManager2 and, against the coin, the first buy, from which TokenManager2
  takes its trading fee; against a token pair, an exact approval of the first buy first. The
  decoder reads `createArg` back and checks each field it holds against the card: the name and
  symbol (the tuple's third and fourth words point to them), the raise (its template's raise index,
  whose asset TokenManager2's `_templates` names), the first buy, the anti-sniper fee, the tax
  settings, and when the signature lapses (decision 0479). `createArg` holds no description, links,
  picture or label: the card's words and picture are the create request's, which four.meme keeps
  off chain with the token's record, and the label is the one the request named. A field it cannot
  read, or one that differs, ends the launch `failed_check` before the card. The simulation then
  runs the call.
- **The settings.** Every option four.meme's create API documents: `label` (one of its ten),
  website, X and Telegram links, the first buy (`preSale`), the anti-sniper fee (`feePlan`), and a
  tax token's buy and sell rates (`feeRate` and `feeRateSell`, each 1, 3, 5 or 10%; the API refused
  the guide's `feeRate` alone, and a rate of 0 on either side), its burn, dividend, liquidity,
  recipient and two charity shares (`giggleCharityRate`, `binanceCharityRate`) summing to 100%, its
  recipient (outside-only, decision 0277's rule) and its dividend minimum (`d × 10^n`, n ≥ 4: the
  API took 10,000 and refused 1,000). The pair is any raise token four.meme's public config
  publishes as open (`PUBLISH`), copied as published (decision 0478 values one binference cannot
  price). Supply, raise and sale share are four.meme's. Undocumented flags stay off.
- **Refusals.** An API that refuses the region, the login or the create names four.meme's reason
  and the owner's next step; a code the client does not know is a fault with the API's words.

## Consequences

- A four.meme launch reaches the card with the same proof as Flap's: uploaded, decoded, simulated.
- A stolen engine key could sign the sign-in prefix with any nonce, which logs in to four.meme as
  the launch wallet; it moves no funds, and the launch wallet's create and trade rules bound what
  it could spend, as for Flap.
- The picture is public on four.meme's servers before the tap, as on Flap.
- Existing launch wallets need `ceiling set` with the owner key for the new rules; until then a
  four.meme launch is `ceiling_lacks_call` before any upload, and `binference check` names each
  such wallet (`wallets.launch_sign_ins`). A rule with another byte bound, as an older template
  wrote, counts as lacking. A ceiling change adds, removes or loosens the rule as one change,
  journaled and announced.
- A nonce longer than six digits, or of another character, fits no template: the launch ends
  `sign_in_unfit` until a release widens the template and each launch wallet's ceiling is written
  again.
- The Cloud signer service signs no personal message yet, so a Cloud launch on four.meme ends
  `sign_in_unsupported` before its card.

## Alternatives

- **Sign in after the tap.** The card would show binference's estimate only; four.meme's create
  call would be checked and simulated after the owner confirmed it, and a mismatch would end a
  launch the owner already tapped.
- **A separate sign-in key.** four.meme binds the create call to the account that logged in, so it
  must be the launch wallet.
- **Any personal message from a launch wallet.** Privy can bind the prefix; nothing needs more.
