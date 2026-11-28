# Spec 5: custody, keys, signing and backups

Status: accepted on 2026-10-06 ([decision 0097](../DECISIONS.md#d0097)), amended by decisions
[0103](../DECISIONS.md#d0103), [0116](../DECISIONS.md#d0116), [0117](../DECISIONS.md#d0117),
[0119](../DECISIONS.md#d0119), [0148](../DECISIONS.md#d0148), [0149](../DECISIONS.md#d0149), [0210](../DECISIONS.md#d0210), [0211](../DECISIONS.md#d0211) and [0217](../DECISIONS.md#d0217). It follows Privy custody (decisions
[0085](../DECISIONS.md#d0085), [0087](../DECISIONS.md#d0087) and [0091](../DECISIONS.md#d0091)).

Approved by the owner on 2026-11-12: the Cloud signer service, section 8, on decisions
[0419](../DECISIONS.md#d0419) to [0425](../DECISIONS.md#d0425).

<a id="section-1"></a>

## 1. The model

Every agent wallet is a Privy server wallet. No machine running binference holds a wallet's private
key. Three keys decide what happens to a wallet:

| Key    | Self-hosted                                                                | Cloud                                                      | Can do                                                                                                           |
| ------ | -------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Owner  | The **owner key** (P-256), shown once at `init`, kept offline by the owner | The user's Privy account, through their bInference sign-in | Own the wallet and its policy: raise the ceiling, save send addresses, export, attach a machine, remove a signer |
| Signer | The **agent key** (P-256), only in the signer process                      | Our signer service's key, in KMS                           | Ask Privy to sign a transaction, inside the policy only                                                          |
| App    | The owner's **Privy app secret**, only in the engine                       | Our app secret, only in the signer service                 | Authenticate API calls; signs nothing by itself                                                                  |

A wallet is owned by the owner (a key quorum holding the owner key's public half, or the Privy
user). The signer is an added signer bound to one policy, the **ceiling** (section 4). Privy refuses
any signature outside the policy, whatever the machine asks.

<a id="section-2"></a>

## 2. Setting up (self-hosted, `binference init`)

1. **Privy app.** The owner creates a Privy app (init prints the steps and the dashboard link),
   turns on server wallets for Ethereum, and pastes the app id and app secret. Init checks both with
   one read call and stores the secret through a secret source (spec 2, section 5).
2. **Owner key.** Init makes a P-256 key pair with the OS CSPRNG and shows the private half once, in
   the terminal only, as a code: `bnok1` followed by the key in base32, in groups of five, with a
   4-byte checksum so a typo is caught. The owner types back its last 6 characters. Init keeps only
   the public half (`custody.privy.ownerKeyPublic`) and forgets the private half when it exits.
   With nobody at a terminal (`--yes`, `--json`, a container or a service), init never makes an
   owner key and never prints a code: it takes the public half from `--owner-key-public`, which
   `binference owner-key create` made on a machine with a terminal, showing the code there with
   the same check-back, and is refused without it
   ([decision 0148](../DECISIONS.md#d0148)).
3. **Agent key.** Init makes a second P-256 key pair for this machine and stores the private half
   through the unlock mode (section 3).
4. **On Privy, with the app secret:** a key quorum for the owner key, a key quorum for the agent
   key, the policy (section 4), and the first agent wallet, owned by the owner quorum, with the
   agent quorum as its signer bound to the policy. Privy's create calls take no authorization
   signature; it asks the owner's signature for every later change to a wallet, a policy or a key
   quorum, and the wallet's signers' for its RPC
   ([authorization signatures](https://docs.privy.io/api-reference/authorization-signatures),
   [create a wallet](https://docs.privy.io/api-reference/wallets/create)).
5. Init reads the wallet back from Privy and refuses to finish unless the owner, the signer and the
   policy are exactly what it asked for.

More wallets (`binference wallet create`, `--launch` for the agent's launch wallet and `--bridge`
for its bridge wallet, section 4)
and policy changes need the owner key again: the CLI asks for the code, uses it for that one
request, and forgets it.

**Cloud** does the same through binference.io: the user signs in, Privy's own window asks their
consent, the wallet is made in their Privy account with our signer service under the policy
([ARCHITECTURE.md section 30](../ARCHITECTURE.md#section-30)).

<a id="section-3"></a>

## 3. The agent key and the app secret at rest

Decided in [decision 0065](../DECISIONS.md#d0065) and [decision 0103](../DECISIONS.md#d0103).

| `engine.unlock.mode` | Where the agent key and the app secret live                                                                                                                                      | Default when              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `keychain`           | The OS keychain: service `binference`, accounts `agent-key` and `privy-app-secret`                                                                                               | A desktop session exists  |
| `file`               | `~/.binference/keys/`, readable only by the service user (`0400`; an owner-only ACL on Windows), or the systemd credentials `binference-agent-key` and `binference-privy-secret` | Headless Linux and Docker |
| `command`            | Secret sources `{ fromCommand: [...] }` (1Password, Vault, pass)                                                                                                                 | Never by default          |
| `manual`             | The agent key in an encrypted file (below), opened by `binference unlock` over IPC after each start                                                                              | Never by default          |

In the `file` mode, a systemd unit passes its credentials in the folder `CREDENTIALS_DIRECTORY`
names. Each credential the unit passes wins over its file in `keys/`, entry by entry; the app
secret falls back to `custody.privy.appSecret`. No other mode reads credentials.

The `manual` file, `~/.binference/keys/agent-key.json`, owner-only:

```json5
{
  format: "binference-agent-key",
  version: 1,
  kdf: "scrypt",
  kdfParams: { n: 131072, r: 8, p: 1, dkLen: 32, salt: "<32 bytes, base64>" },
  cipher: "aes-256-gcm",
  iv: "<12 bytes, base64>",
  aad: "binference-agent-key-v1:<install id>",
  ciphertext: "<base64>",
  tag: "<16 bytes, base64>",
}
```

It is written to a temporary file in the same folder, synced, then renamed over the old one.

**The browser push key** ([decision 0158](../DECISIONS.md#d0158)): `keys/web-push-vapid` holds the
VAPID private key (P-256, PKCS #8 in base64url), owner-only, in every unlock mode; never in
`config.json5` or a database. `binference init` makes it, and the engine makes it at start when it
is missing, as on a new machine, whose copy leaves `keys/` behind; browsers subscribed to the old
key then subscribe again. An entry the engine cannot read leaves it without browser push, logged as
`web_push.key_unreadable`, and never stops a start.

Once both secrets open, Privy checks the app with one read and the signer starts with the agent
key, which must answer the public half the wallets name as their signer; only then does the engine
unlock. A failure there runs the engine locked too, never stops it: `app_secret_rejected` when
Privy refuses the app, `custody_unreachable` when Privy does not answer, `signer_failed` when the
signer does not start or holds another key ([decision 0117](../DECISIONS.md#d0117)), and
`signer_revoked` when a live wallet on Privy no longer lists this machine's agent key as its
signer, which `binference unlock` does not clear; such an engine leaves the owner's bot alone
([decision 0140](../DECISIONS.md#d0140)). A signer that
stops later locks the engine again with `notice.signerStopped`. `binference unlock` runs the whole
step again. After a start that found Privy out of reach, the engine retries the step by itself, up
to five more times within five minutes, each wait a random share of 10, 20, 40, 80 and 160
seconds; once they are spent it stays locked with `notice.privyUnreachable`
([decision 0119](../DECISIONS.md#d0119)).

While locked, the engine answers reads, refuses signing with `engine.locked`, and auto orders, auto
mode and webhook rules wait. A Confirm of a live intent fails with `engine.locked` and changes
nothing: its card stays open, so the owner confirms again once unlocked. Paper intents and Cancel
work as ever, and auto mode opens a card for a live intent (`autoAsks.locked`, spec 4). A notice
tells the owner on every surface. `binference check` warns in
`file` mode: a copy of the disk plus that folder lets someone sign inside the ceiling until the
owner removes the agent key.

<a id="section-4"></a>

## 4. The ceiling: each wallet's Privy policy

The policy is the second wall ([rule 18](../ARCHITECTURE.md#rule-18)). It allows only:

1. **Chain 56** (BSC), and later each chain the owner enables.
2. **Venue calls** ([decision 0149](../DECISIONS.md#d0149)): each function an enabled venue
   declares its trades call, matched by `function_name` with its JSON ABI, on the contracts that
   declare it, with a native value at most the per-transaction cap (`defaults.ceiling.perTxBnb`, 1
   BNB by default, [decision 0094](../DECISIONS.md#d0094)), or a cap of the call's own where its
   venue declares one: StakeHub's `delegate` and Lista's `deposit` each carry at most 100 BNB in a
   rule of its own, such as `Call delegate, own cap, chain <id>`, whatever the per-transaction cap
   ([decisions 0325](../DECISIONS.md#d0325) and [0332](../DECISIONS.md#d0332)). An input the venue pins, such as
   `dagSwapTo.receiver` on OKX's router, must be the wallet itself. Each call holds only while the
   native coin the wallets sent in the last 24 hours stays within the chain's cap. No rule names an
   executor, a token or a Permit2.
3. **Bridge deposits** ([decision 0302](../DECISIONS.md#d0302)): a deposit an enabled bridge venue
   declares, one rule per route of each destination chain
   (`Bridge <function>, chain <id> to <destination>, <n>`): the function on its contract with no
   native coin, its depositor the wallet itself, its recipient one of the addresses saved for that
   destination ([decision 0313](../DECISIONS.md#d0313)), as 20 bytes in an `address` input or 32
   in a `bytes32` input, the destination chain's id, and the route's token that leaves with its
   token that arrives, as a pair. Every write of the ceiling works the recipients out again from
   the agent's saved addresses, so removing a saved address or replacing the rescue address takes
   it out of every destination in the same change. Saving an address for a destination rewrites
   each live wallet's call rules, which adds that destination's rules where a venue's routes reach
   it. Where an agent saved an address for a destination, its rules there also pay the rescue
   address in effect, and a new one that waits, once the plain-wallet check passed for that agent:
   no code on its own chain or on the destination, read with the owner key at a rescue address
   change, a save for a destination and `ceiling set`, and kept per agent in
   `safety.rescue_reach` from what custody holds after the write. It joins after the saved
   addresses while the chain's 100 leave room, and counts against them
   ([decision 0321](../DECISIONS.md#d0321)). A route whose token that leaves
   has no 24-hour approval cap on the chain is refused, so a deposit loses at most that cap
   ([decision 0305](../DECISIONS.md#d0305)). A destination with no saved address has no rule. The
   deposit's message must be empty, which the signer checks: Privy takes no condition for an empty
   value.
4. **Approvals:** `approve(spender, amount)` on any token, only when `spender` is a contract an
   enabled venue declares as its spender, and only while each capped token's approvals in the last
   24 hours stay within its cap; never `setApprovalForAll`.
5. **Sends** ([decision 0091](../DECISIONS.md#d0091)): a native transfer, or a token
   `transfer(to, amount)`, only when the recipient is the rescue address or an address saved for
   that chain: an address saved for Base is never paid by a send on BSC
   ([decision 0313](../DECISIONS.md#d0313)). One
   exception: a 0-value transfer to the wallet itself, which is how a stuck transaction is cancelled
   (spec 6, section 6). Saving an address changes the policy, so it needs the owner key
   (self-hosted) or the user's Privy sign-in (Cloud).
6. **Signing method** `eth_signTransaction` only. No `personal_sign` but a launch wallet's
   launchpad sign-in (below), no typed data except named Permit2 domains towards a registry
   spender, and no EIP-7702 authorization: no rule names
   `eth_sign7702Authorization`, so Privy denies every one (Privy refuses a rule for that method
   without conditions, so the ceiling holds no `DENY` rule for it; the exact match of section 6
   refuses a ceiling that gained an allow rule).

Everything else is refused by Privy.

**A launch wallet's ceiling** ([decision 0217](../DECISIONS.md#d0217)). An agent may hold one
launch wallet, made with the owner key by `binference wallet create --launch`. Its ceiling holds
every rule above, and on each chain, for every launchpad the install runs, one rule per call the
launchpad declares on the contracts each launch makes (`Launch call <function>, chain <id>`): the
function by `function_name` with its JSON ABI and no `to` condition, each input the launchpad pins
equal to `{{wallet.address}}`, at most the per-transaction cap and under the chain's 24-hour native
cap; and, when a launchpad names a launch contract as its spender, `Launch approvals, chain <id>`:
an `approve` with no native coin naming any spender, under each capped token's 24-hour cap; and,
for every launchpad the install runs whose sign-in template the chain registry holds,
`Launch sign-in <venue>, chain <id>`: a `personal_sign` whose message `content` starts with the
template's prefix and whose `byte_length` is at most the prefix's bytes and the most its nonce
holds, which Privy binds and no more of a message ([decision 0477](../DECISIONS.md#d0477)); the
read-back refuses a looser bound or any other message rule, and Privy's signature must recover to
the launch wallet before the engine uses it. No
agent wallet's ceiling holds a launch rule, and no ceiling lists a launch wallet as a recipient:
saving a launch wallet's address, or making it the rescue address, is refused as
`address.launch_wallet`, and a saved address that names one never reaches a ceiling
([decision 0218](../DECISIONS.md#d0218)). The owner funds it from outside. A thief with this
machine's keys can take what the launch wallet holds, within the 24-hour caps for the coin, WBNB,
USDT, USDC and ETH, and nothing more from the agent's other wallets than the promise below allows. Curve
sales and sales through the pools pay the launch wallet, so its proceeds stay there until a rescue
takes them back; an allowance a stolen key grants from it outlives a rescue, so after a theft the
owner funds that launch wallet no more.

**A bridge wallet's ceiling** ([decisions 0303](../DECISIONS.md#d0303) and
[0307](../DECISIONS.md#d0307)). An agent may hold one bridge wallet, made with the owner key by
`binference wallet create --bridge` and funded from outside only. Its ceiling holds the calls every
bridge venue the install runs marks as a bridge wallet's alone, whichever venues the agent uses:
Relay's depository deposits, its depositor the wallet itself, and approvals naming the depository,
under the same 24-hour caps; the sends to the rescue and saved addresses; and the cancel. A
ceiling change keeps those deposits whatever venues it names, and one that would leave the bridge
wallet none, as when the install no longer runs a bridge venue, is refused as
`wallet.no_bridge_calls`. It holds no other venue's call, spender or bridge deposit, so
the bridge wallet cannot swap. A Relay deposit names only an order id, so a thief with this
machine's keys can take what the bridge wallet holds; no other wallet's ceiling lists a Relay call,
and the signer refuses one from any other wallet. No ceiling lists a bridge wallet as a recipient:
saving its address, or making it the rescue address, is refused as `address.bridge_wallet`. A
rescue empties it with the agent's other wallets.

**What it promises** ([decision 0149](../DECISIONS.md#d0149)). A machine whose keys are stolen
cannot send BNB or a token to an address the owner did not save, cannot call a contract or a
function no enabled venue declares, and cannot approve a spender no enabled venue declares. Through
venue calls it can lose at most the 24-hour caps: the BNB the wallets send, and the approvals of
WBNB, USDT, USDC and ETH ([decision 0305](../DECISIONS.md#d0305)). It can trade at a bad price inside them, and sell any other token the wallet
holds at any price: a swap into a pool its caller owns pays the caller, whatever its receiver
field says, and Privy reads only a function's top-level inputs.

**The 24-hour caps** are Privy aggregations: rolling sums Privy records after it signs, at most 10
per app. Init makes them once, owned by the owner key's quorum, and every ceiling of the install
names the same ones, so they bound all its wallets together. Each is twice
`defaults.limits.rollingDayUsd`, counting BNB and WBNB at $100, each stablecoin at $1 and ETH at
$1,000: 10 BNB, 10 WBNB, 1,000 USDT, 1,000 USDC and 1 ETH by default. The native sum counts every transaction on the chain,
sends to saved addresses among them; a send itself is never capped. They are disaster limits:
parallel requests can pass together and a request counts once signed, landed or not, so the engine's
rolling caps stay the main money limit. `binference ceiling` and `ceiling/get` show each cap: what
it counts, its size in the asset's units and in dollars at the floor price, and its window. The
owner key resizes them with `binference ceiling set --day-cap-usd <dollars>`: each cap becomes that
many dollars at its floor price in every ceiling of the install, through the rules that compare it;
the aggregations and their sums stay ([decision 0151](../DECISIONS.md#d0151)).

Nor can it pin a transaction's calldata: Privy's transaction conditions read only `to`, `value`
and `chain_id`, so the self-cancel rule allows any calldata to the wallet itself. The ceiling
relies on the wallets never carrying delegated code, which only an EIP-7702 authorization the
wallet signs could set; no rule allows one, and the signer refuses a type 4 transaction
or an authorization list (section 5.2, rule 4).

Nor can it deny one function on every contract. Privy denies every transaction that a `DENY` rule
on calldata cannot decode, plain sends among them, so the policy holds allow rules only. A venue
call carries only a function its venue declares, so no rule allows `setApprovalForAll` on a
contract, and the signer's hard rules (section 5.2) refuse it too.

**Under the ceiling,** the engine's limits (per-trade and daily caps, send levels, allow and deny
lists) can be loosened from the terminal, the console or the Mini App
([decision 0089](../DECISIONS.md#d0089)), never past the ceiling. Raising the ceiling, adding a
venue to it, or saving a send address is an owner-key action in the CLI:
`binference ceiling set` and `binference address add`, each asking for the owner key code. The owner
key never enters a browser or a chat.

Send levels ([ARCHITECTURE.md section 11](../ARCHITECTURE.md#section-11)) now apply within the saved
addresses: levels 0 and 1 send to any saved address with a tap; level 2 makes a newly saved address
usable by a send 24 hours after saving, while a bridge pays it at once
([decision 0464](../DECISIONS.md#d0464)); level 3 allows no sends.

<a id="section-5"></a>

## 5. The signer process

- The engine starts the signer as a child process and passes it, over stdin, one line of settings
  (the enabled chains and Privy's API origin) and then the agent key, read from the unlock mode.
  The signer never reads config, the databases or the network.
- The engine builds each Privy request (`POST /v1/wallets/<id>/rpc` with method
  `eth_signTransaction`). The signer checks it (section 5.2) and returns Privy's authorization
  signature over that exact request. The engine adds the app secret, sends it to Privy, receives the
  signed raw transaction, stores it, and broadcasts it through private relays
  ([rule 6](../ARCHITECTURE.md#rule-6)). Neither half can sign alone: the app secret cannot
  authorize, and the agent key cannot reach Privy.
- Key buffers are zeroed after use and on exit. The service units turn core dumps off (`LimitCORE=0`
  for systemd, the equivalent for launchd).
- It talks to the engine over its standard input and output, pipes only the engine holds, one
  JSON line per message and one request at a time per wallet. It opens no socket or named pipe:
  Node's permission model allows one only with `--allow-net`, which allows every TCP connection
  too, and the signer runs with no grant at all.

<a id="section-5-1"></a>

### 5.1 Requests

| Request           | Fields                                                                                                                                                                                                                                                | Answer          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `publicKey`       | none                                                                                                                                                                                                                                                  | `{ publicKey }` |
| `authorize`       | `wallet`, `request` (Privy method, URL, body and the `privy-` headers the signature covers), `intent`, `step`, `authorization` (a confirmation, an order, a webhook rule or the auto mode), `termsHash`, `allowed` (the registry's set for this step) | `{ signature }` |
| `authorizeSignIn` | `wallet` (a launch wallet), `request` (Privy's `personal_sign` request), `intent` (the token launch), `launchpad` (the venue whose sign-in template the settings hold)                                                                                | `{ signature }` |

Every request is a zod-checked JSON message with an `id`. Unknown requests are refused. The
`authorize` request is one type in `@binference/chain`, which the engine, custody and the signer
share, and so is `authorizeSignIn` ([decision 0477](../DECISIONS.md#d0477)). The signer's settings
line holds the enabled chains, Privy's origin, each chain's network fee cap and the registry's
launchpad sign-in templates on those chains. Privy's signature covers `{ version: 1, method, url, body, headers }` as RFC 8785 JSON,
where `headers` holds `privy-app-id` and, when the request has them, `privy-idempotency-key` and
`privy-request-expiry`, and no other header
([implementing signing directly](https://docs.privy.io/controls/authorization-keys/using-owners/sign/direct-implementation)).

<a id="section-5-2"></a>

### 5.2 Hard rules the signer checks itself

The signer reads the transaction out of the Privy request body and trusts nothing else the engine
says without checking it:

1. The chain is enabled and is the transaction's chain.
2. `to` is in `allowed`: the venue's declared contracts, a token for an exact approval to a registry
   spender, or the confirmed recipient of a send, bridge or rescue. A call to a contract whose
   functions the venues declare (`allowed.calls`) calls one of them, so a sibling such as Across's
   `fillRelay` or StakeHub's `redelegate` breaks this rule. An approval is never sent to a
   contract `allowed.unapproved` lists, such as the ERC-8004 identity registry, whose `approve`
   shares ERC-20's selector ([decision 0304](../DECISIONS.md#d0304)), and never names a spender
   only a wallet of another role may approve (`allowed.walletOnlySpenders`, such as Relay's
   depository, a bridge wallet's alone, [decision 0303](../DECISIONS.md#d0303)). A call's inputs
   are what `allowed.callInputs` says, read from its calldata: each input a venue pins is the wallet
   itself, each a bridge deposit binds equals the confirmed plan's recipient, chain, token that
   leaves, token that arrives and, when the venue names its input, amount sent, and each it keeps
   empty, such as a deposit's message, is empty ([decision 0302](../DECISIONS.md#d0302)). A bridge
   deposit whose check does not name all of those and the least output breaks this rule. The
   engine fills a bridge's check from its confirmed quote: the recipient's 20 bytes, the venue's id
   of the destination chain, both tokens' 20-byte contracts, the amount sent and the least output;
   a recipient or token of another length has no such form, so its deposit breaks the rule
   ([decision 0319](../DECISIONS.md#d0319)).
   From a launch wallet
   (`wallet.role` is `launch`), a call may also go to, and an approval name, a contract of the
   launch the step trades on (`allowed.launch`), which the engine reads from the launchpad as the
   wallet queue takes the intent and again before each later step and speed-up, and an approval
   may also name a registry contract of the route's venues; from any other wallet such a call or
   approval breaks this rule ([decision 0217](../DECISIONS.md#d0217)). The engine asks the signer
   only with the launch read in hand ([decision 0218](../DECISIONS.md#d0218)). The wallet's role
   and its launch contracts both come from the engine, so against a compromised engine process
   this rule adds no wall for a launch wallet, as for any wallet's `allowed`.
3. Value and amounts equal the plan's amounts for that step; an approval is never above the step's
   amount, and never unlimited; a call names at least the least amounts `allowed.callInputs` sets,
   such as a bridge deposit's output.
4. The method is `eth_signTransaction`; no EIP-7702 authorization, no `personal_sign`, and typed
   data only for a named domain. The request carries `privy-request-expiry`, at most 5 minutes
   from now, so no signature lasts longer. One exception comes as an `authorizeSignIn` request of
   its own ([decision 0477](../DECISIONS.md#d0477)): a `personal_sign` of a launchpad's sign-in,
   from a wallet whose role is `launch`, on an enabled EVM chain (else rule 1), `POST` to the
   wallet's RPC URL with that expiry, its body exactly the SDK's `personal_sign` of a UTF-8
   message, naming a launch intent and a launchpad whose template the settings hold on the
   wallet's chain, the message its prefix's bytes then 1 to its most nonce bytes, each an allowed
   character, compared as bytes. Every other personal message breaks this rule. The wallet's role,
   the intent and the templates come from the engine, which writes the signer's settings and reads
   the launch again before each sign-in, so the template is a wall against the engine's mistakes
   only: against a compromised engine process, what binds a sign-in is Privy's rule, the prefix and
   the byte bound, and it moves no funds.
5. The fee per gas is at most the chain's network fee cap from the signer's settings, whatever
   authorized the transaction, and a chain with no cap there signs nothing ([decision
   0143](../DECISIONS.md#d0143)). `termsHash`, the hash of the request, quote and plan that run
   (spec 6, section 1), matches the authorization's: a confirmation that has not expired, the fill
   grant of an auto order's or a webhook rule's fill, or the agent's current auto-mode grant for
   an intent that passes the auto test (spec 6, section 5). A webhook rule's fill signs only under
   its own fill grant, never under the rule's card alone ([decision 0338](../DECISIONS.md#d0338)).
   A fill grant holds for the intent it names while its source, the order or rule the engine read
   right before the signature, holds the card terms the owner confirmed, is `active`, before its
   expiry, with a fill left and with the fills it had when the fill was proposed; the transaction
   pays at most the grant's fee cap per gas and spends at most the grant's most of what the fill
   spends, a call's native value for the coin or an approval's amount for a token, and sends no
   coin with a call while the fill spends a token; a send never fills an order or a rule; and the
   grant lasts 60 seconds from the fill's confirmation ([decision 0210](../DECISIONS.md#d0210)). A
   grant longer than 60 seconds, or granted after now, holds nothing. A step after the fill's first
   also signs while a freeze pauses its source, so a sale under way finishes. While the signer
   runs, it signs one fill intent per source and fills before: a step of another intent under the
   same count breaks rule 5. An approval of the fill's token for 0, which resets one its earlier
   step set, signs whatever the source became, until 60 seconds after the grant expired ([decision
   0211](../DECISIONS.md#d0211)). One exception: a cancel (rule 6) of the confirmed intent, or of a
   fill whatever its source became, signs for 60 seconds after its confirmation or grant expired
   ([decision 0116](../DECISIONS.md#d0116)). A fill grant, its source as read now and the fill's
   terms hash all come from the engine, which the signer checks only against each other, its own
   clock and fee cap, and its memory of the fills it signed, which a restart clears. Against a
   compromised engine process, which can forge both the grant and the terms hash, this rule adds no
   wall for an order's or a rule's fill, as for an auto grant; rules 1 to 4 and the Privy ceiling
   with its 24-hour caps still bound what it can do.
6. For a speed-up or a cancel at an already used nonce: the calldata is identical (speed-up) or the
   transaction is a 0-value transfer to the wallet itself (cancel).

A refusal is logged with the rule number, never with key material, and raises
`notice.signerRefused`, which names the rule in plain words on every surface.

<a id="section-6"></a>

## 6. Recovery and machine changes

- **Lost or replaced machine:** `binference init --attach` on the new machine asks for the Privy app
  details and the owner key, makes a new agent key, adds it as each wallet's signer and removes the
  old one, all signed with the owner key. The wallets, their addresses and their funds never move. A
  backup (section 7) brings back orders, history and settings. Each wallet changes in one request
  the owner key signs, which sets the new key as its one signer, so no wallet takes two machines'
  signatures; attach runs on a folder that holds the install and prints this machine's signer ID
  ([decision 0140](../DECISIONS.md#d0140)). No wallet moves until Privy reads the new key quorum
  back holding this machine's agent key alone. Each change of attach and of `signer revoke`
  expires 5 minutes after it is signed; one Privy reads later stops the move there as expired,
  and the same command again goes on from where it stopped.
- **Planned move** ([decision 0142](../DECISIONS.md#d0142)): the owner runs
  `binference service remove` on the old machine, copies its state folder without `keys/` to the
  new machine, and runs `binference init --attach` there. Attach refuses a copy whose
  `engine.sqlite` was left open (its `engine.sqlite-wal` or `engine.sqlite-shm` is there), and a
  copied `keys/agent-key` that holds the key the wallets name now. A secret source of
  `config.json5` that names a file in the old folder's `keys/` moves to this folder's `keys/`, and
  attach asks for that secret, hidden. Once backups exist, `binference init --attach --restore
<file>` replaces the copy.
- **Lost machine with no backup** ([decision 0142](../DECISIONS.md#d0142)): `binference init
--attach` on an empty folder rebuilds what Privy holds. It warns first that history, orders,
  settings, wallet labels, saved addresses and the bot's pairing start fresh. It takes the Privy
  app and the owner key, finds the wallets the app holds whose owner is the owner key alone (Privy's
  `authorization_key` filter), each under one ceiling the same key owns whose rules are exactly
  the ones binference builds, its token sends paying the addresses its native sends pay. It
  lists each wallet with the time Privy made it and marks each launch wallet, and reads the
  rescue address when every ceiling lets sends pay exactly one address in common, never a launch
  wallet's; otherwise the owner names one of the shared addresses. It adopts launch wallets too
  ([decision 0218](../DECISIONS.md#d0218)): after the agent wallets, the newest first, which
  becomes the agent's launch wallet; any other is an extra launch wallet that nothing trades from,
  which `wallet list` and `binference check` name so the owner rescues it. It adopts bridge
  wallets the same way, after the launch wallets ([decision 0307](../DECISIONS.md#d0307)): a
  wallet whose ceiling names a contract only a bridge wallet calls or approves, such as Relay's
  depository, is one, and the rescue address is never a bridge wallet's. An owner key that owns
  only launch or bridge wallets is refused. Nothing changes on Privy until the owner types the number of wallets found. Then, as
  `init` does, it takes the bot and the limits, makes one agent with the default settings and this
  machine's agent key, moves every wallet's signer to that key, records each wallet with its
  ceiling, and issues the bot's pairing link. A folder that holds a config file but no install is
  refused.
- **Machine compromised:** `binference signer revoke` from any other machine with the owner key, or
  the Privy dashboard, removes the agent key at once. Funds stay; the attacker could only have
  signed inside the ceiling until then. A revoke never removes the engine's own key or a wallet's
  last signer: attaching the machine that replaces it does that. `binference service remove` on
  the old machine keeps it from starting at login ([decision 0141](../DECISIONS.md#d0141)).
- **Owner key lost:** the wallets keep working inside the ceiling, but nothing can loosen it, export
  a key or attach a machine. The owner moves funds out to the rescue address (always allowed) and
  starts again with a new owner key. `init` says so when it shows the code.
- **Export:** `binference wallet export` (IPC only) asks for the owner key, requests Privy's export
  with a fresh HPKE key pair, decrypts it in the CLI process, prints it once and zeroes it.

<a id="section-7"></a>

## 7. Backups

Decided in [decision 0055](../DECISIONS.md#d0055), amended by
[decision 0164](../DECISIONS.md#d0164); restores by [decision 0162](../DECISIONS.md#d0162) and
[decision 0163](../DECISIONS.md#d0163).

<a id="section-7-1"></a>

### 7.1 What a backup holds

A tar archive of:

- snapshots of `engine.sqlite` and `agent.sqlite`, made with SQLite's `VACUUM INTO` (never a copy of
  a live file);
- `config.json5` (secret sources are references, so no secrets travel);
- `workspace/` (every agent's files and skills);
- `manifest.json`: the binference version, schema versions, the Privy app id and wallet ids, the
  file list with SHA-256 of each.

The agent key and the app secret are never in a backup.

<a id="section-7-2"></a>

### 7.2 The file

`~/.binference/backups/binference-<install id>-<yyyymmdd-hhmm>-<kind>.bnfbak`

1. **Header**: one line of JSON, then a newline:
   `{ format: "binference-backup", version: 3, installId, createdAt, kind, binferenceVersion, cipher: "aes-256-gcm-stream", chunkBytes: 65536, noncePrefix, wrappedKey }`.
2. **Data key**: 32 random bytes per backup. `wrappedKey` is the data key sealed with HPKE (RFC
   9180: DHKEM P-256, HKDF-SHA256, AES-256-GCM, `info` `binference-backup v3`) to the public half
   of the **sealing key** ([decision 0164](../DECISIONS.md#d0164)). The machine can make backups
   without the owner key; only the owner key can open them.
3. **Body**: the tar archive in 64 KiB chunks. Chunk `i` is AES-256-GCM under the data key, with
   nonce `noncePrefix (8 random bytes) || i (4 bytes, big-endian)` and associated data
   `SHA-256(header) || i || final flag (1 byte)`, so chunks cannot be reordered, dropped or cut off
   at the end.
4. A wrong owner key fails at the HPKE step, before any chunk is read.

**The sealing key.** The owner key signs Privy requests with ECDSA and does nothing else; backups
are sealed to a P-256 key pair derived from it. HKDF-SHA256 (RFC 5869) over the owner key's 32-byte
private scalar, with no salt and the `info` `binference sealing key v1`, gives 32 bytes of keying
material; RFC 9180's DeriveKeyPair for DHKEM(P-256, HKDF-SHA256) maps them to a valid scalar. The
same owner key always derives the same sealing key, and the owner key code stays the one secret
the owner keeps. The install keeps the sealing key's public half in `custody.seal_key_public`:
`binference init` when it makes the owner key at the terminal, `init --attach`, a rebuild and a
restore from the owner key they are given. An install made before, or one whose owner key init
took by its public half alone, keeps none until the owner key is entered once in any request that
proves it (a ceiling change, an export, a signer revoke, an attach, a restore); binference then
derives the key and keeps its public half, and `binference status` shows the `backup_key` signal
as needing a look until it has.

**Version 2.** A backup made before the install kept the sealing key says `version: 2`; its data
key is sealed to the owner key's own public half with the `info` `binference-backup v2`. It still
opens with the owner key; a version 3 file opens with the sealing key alone.

**Who wrote it.** Sealing says who may open a file, not who wrote it: anyone who knows the public
half can seal a file to it. The install therefore records the SHA-256 of each backup file it writes
and of its header line in `engine.sqlite` (`backups.file_sha256`, `backups.header_sha256`;
[decision 0163](../DECISIONS.md#d0163)), and a restore checks a file against them (section 7.4).

<a id="section-7-3"></a>

### 7.3 Schedule and checks

- Daily at 03:30 owner time, and before every update and migration. Kept: 7 daily, 4 weekly (the
  Sunday ones), the last 3 before updates and migrations. A Sunday backup counts among the daily
  ones too. Backups the owner takes by hand stay until the owner removes them.
- A missed night is caught up: when the engine starts, or the machine wakes from sleep, and the
  newest daily or weekly backup is more than 24 hours old, one is taken at once, weekly on a
  Sunday. With none yet, the 24 hours count from when this machine's agent key became the
  wallets' signer. The engine sees a wake as a jump of its wall clock between two of the backup
  timer's one-minute ticks, since a sleeping machine stops the timer, never the wall clock.
- A failed backup before a migration stops the start: the migration never runs without it.
- Each new backup is verified right after it is written, while the engine still holds its data key:
  the file is read back, every chunk's tag and every file's SHA-256 checked, then the data key is
  zeroed. Verification never needs the owner key. Only then is the backup copied to `backups.copyTo`
  and marked `verified_at`.
- A failed backup or check raises a notice.

<a id="section-7-4"></a>

### 7.4 Restore

A backup is restored by `binference backup restore <file>` on this machine's install, or by
`binference init --attach --restore <file>` on a new machine. Both run in the CLI, never in the
engine ([decision 0152](../DECISIONS.md#d0152)): the owner key comes only from the terminal's hidden
prompt and never travels to the engine, and protocol v1 serves no `backup/restore`.

1. Ask for the owner key; open `wrappedKey` (with the sealing key it derives for a version 3
   file, with the owner key itself for a version 2 one).
2. Decrypt to a temporary folder in the state folder and verify every tag and hash.
3. Refuse a backup whose schema versions are newer than this binference.
4. Prove the backup genuine ([decision 0163](../DECISIONS.md#d0163)), before anything opens the
   databases it holds: a file whose header digest and file digest match a record of the state it
   would replace goes on. Any other file, and every file on a machine whose state holds no records,
   is shown with its install id, its time and its wallets, with a warning, and goes on only once
   the owner types the day it was taken, `yyyy-mm-dd`.
5. Check that the wallets in the manifest are the ones Privy reports for this owner; a mismatch
   stops the restore.
6. Show what the restore changes and ask to go on ([decision 0162](../DECISIONS.md#d0162)): what
   it keeps as it is now, where the history ends, the agents and wallets that come or go, and the
   backup's stricter guards that stay. A launch or bridge wallet made after the backup is named as
   such, with the step to rescue what it holds first, since the restored install no longer rescues
   it or refuses it as a payee ([decision 0307](../DECISIONS.md#d0307)). The owner types the
   backup's day to go on.
7. Stop the engine; under the engine lock, carry the guards of the state it replaces into the
   restored `engine.sqlite` (below) and keep the sealing key's public half there when its custody
   has none; move the current state aside (kept 7 days) and put the restored files in place, all or
   nothing; start the engine. Startup runs migrations and reconciliation as usual
   ([ARCHITECTURE.md section 24](../ARCHITECTURE.md#section-24)).

**A restore never loosens the install** ([decision 0162](../DECISIONS.md#d0162)). Read from the
`engine.sqlite` it replaces, once the engine stopped, and written into the restored one in one
transaction:

| What                                                                                                       | After the restore                                                                       |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| client tokens, console devices, push subscriptions, pairing and start codes, Mini App launches and tickets | as they are now: a revoke stays revoked, nothing the backup alone holds comes back      |
| the Telegram owner, the rescue address, its pending change and the rescue rules                            | the newer ones                                                                          |
| a freeze of the install or of an agent; an archived agent                                                  | stays                                                                                   |
| an agent's paper mode, manual approval mode, send level, each limit                                        | the stricter of the two in effect now; a looser one asked since still comes at its time |
| an address book entry removed since                                                                        | stays removed                                                                           |
| the outflows the rolling 24-hour cap counts now                                                            | `carried_outflows`, counted in the place of the restored copy's own                     |
| the backup records                                                                                         | both                                                                                    |

A replaced `engine.sqlite` that does not open is said so before the owner confirms, and nothing of
it can be carried; one of an older schema is refused until binference started once on it.

**All or nothing.** The restored files are staged in a folder of the state folder, so each move is
a rename on one disk. When a rename fails, every rename made is reversed, newest first, and nothing
changed; a reversal never moves onto a path a failed move still holds, and one that fails too
leaves both states where the refusal names them, with nothing started. When the engine does not
reach `ready` or `locked` after the start, the restore stops it, puts the replaced state back,
starts the engine again on it and exits 1. The staged folder goes once the swap is done or undone.

`binference backup restore <file>` checks before it stops the engine, so a refusal changes nothing:
the Privy app must be the one `config.json5` names, the wallets must match (step 5), and Privy must
list the backup's agent key quorum as each wallet's signer now, so no signer moves. A backup that
names another signer is refused with a pointer to `binference init --attach --restore`. It then
stops the engine as `binference stop` does (`engine/stop`, then the service manager for the
background service), carries the guards and swaps the files under the engine lock, and starts the
engine as it ran: the background service again, or, for an engine that ran in a terminal, in the
foreground in the restore's terminal. An engine that was not running stays stopped. A refusal after
the stop starts the engine again as it ran. `init --attach --restore` makes this machine's new
agent key the wallets' signer after the swap; when it stops before a wallet moves, the restore is
undone.

<a id="section-8"></a>

## 8. bInference Cloud: the signer service

Approved by the owner on 2026-11-12, on decisions [0419](../DECISIONS.md#d0419) to
[0425](../DECISIONS.md#d0425); decisions [0426](../DECISIONS.md#d0426) and
[0427](../DECISIONS.md#d0427) amend sections 8.4 and 8.7. Sections 1 to 7 stay as they
are. On bInference Cloud one signer service signs every Cloud wallet's transactions in the place
of section 5's signer process ([ARCHITECTURE.md section 30](../ARCHITECTURE.md#section-30)). Its
code lives outside the public repo; this section is what it does, so the public Cloud client and a
fake of the service can be built from it alone.

<a id="section-8-1"></a>

### 8.1 The service and its key

- **The key.** bInference's Privy authorization key is a P-256 signing key made inside a KMS that
  signs SHA-256 digests and exports nothing private ([decision 0419](../DECISIONS.md#d0419)). The
  service reaches it through its own port, `SigningKey`: `publicKey`, `sign` and `readBack`. The
  KMS is AWS KMS (`ECC_NIST_P256`, `SIGN_VERIFY`, origin `AWS_KMS`), in an AWS account that holds
  only the signer service; Google Cloud KMS with `HSM` protection stays the alternative.
- **The app secret** of bInference's Privy app lives only in the service, which sends every
  signing request to Privy itself: no worker holds the key or the secret.
- **Its own network.** It takes connections only from the workers' network, on one port, over
  mutual TLS ([decision 0420](../DECISIONS.md#d0420)); it reaches only the KMS's private
  endpoint, Privy's API and the Cloud database; it has no public address.
- **Its own database role,** `binference_signer` (spec 3, section 6.6): it reads the install's
  rows the checks need and the shared schema's `agent_leases` and `breaker`, and writes only its
  own schema, `signer` (section 8.4).
- **The key policy** allows the service's runtime role `kms:Sign` with `ECDSA_SHA_256` on a
  digest, and `kms:GetPublicKey`, `kms:DescribeKey`, `kms:GetKeyPolicy` and `kms:ListGrants`; it
  allows a break-glass role, behind a second factor, to read, replace, disable, enable or schedule
  the deletion of the key, and never to sign; it denies every principal `kms:CreateGrant`,
  `kms:ReplicateKey`, `kms:UpdatePrimaryRegion` and `kms:ImportKeyMaterial`, and `kms:Sign` to any
  principal but the runtime role. It names no account root.
- **The read-back.** At start, and every hour after, the service reads the key's spec, usage,
  origin and state, its policy, which must equal the list above statement by statement, its
  grants, which must be none, and its public half, which must equal the key in Privy's key quorum
  of the service. Until every part matches, it signs nothing and answers `locked` with
  `key_check`.

<a id="section-8-2"></a>

### 8.2 What it signs

`eth_signTransaction` only, under section 5.2's hard rules, from the public `signer` package
unchanged, which exports its rule check for the service. What differs is where each fact comes
from: the service reads it from the install's rows, never from the worker
([decision 0421](../DECISIONS.md#d0421)).

| Rule                          | On Cloud                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The chain                  | Unchanged. The enabled chains and their fee caps are the service's own settings.                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2. `to` and the call's inputs | Unchanged. The allowed set is the service's own: the registry and the venues' declarations of the release it runs, the confirmed plan's recipients and bridge terms, and a launch's contracts from the confirmed quote.                                                                                                                                                                                                                                                               |
| 3. Value and amounts          | Unchanged. The plan is the intent's stored plan.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4. Method and expiry          | Unchanged. The service builds the Privy request, with `privy-request-expiry` at most 5 minutes ahead.                                                                                                                                                                                                                                                                                                                                                                                 |
| 5. Fee cap and authorization  | Unchanged checks, on facts a worker cannot forge alone: the terms hash worked out again from the intent's stored request, quote, plan and card version; a confirmation row, which only the ingress writes; an auto grant only while the agent's approval mode, which only the ingress turns to `auto`, says so; a fill grant only while its source's own confirmation holds its terms hash. The fills signed per source are the service's stored reservations, which a restart keeps. |
| 6. Speed-up and cancel        | Unchanged. The transaction signed before at the nonce is the one the service's own reservation records, never one the worker names.                                                                                                                                                                                                                                                                                                                                                   |

The service also refuses what no self-hosted rule covers: a worker that does not hold the
install's lease, a pulled breaker, a step that would pass the user's 24-hour sums (section 8.4),
and a nonce another intent's step holds.

Section 5's rules for the signer process differ by design: the key never sits in the service's
memory, since the KMS signs, so no key buffer needs zeroing; the service has a network, its own,
where the process has none; and two requests for one wallet's nonce meet at that nonce's
reservation (section 8.4), in the place of the process's one request at a time.

<a id="section-8-3"></a>

### 8.3 How a worker asks

A worker sends `POST /v1/sign`, at most 4 KiB of JSON, over TLS 1.3 with its client certificate,
whose URI name `spiffe://binference.io/worker/<worker id>` carries the worker id
([decision 0420](../DECISIONS.md#d0420)). The service takes the worker id from the certificate
alone. The request names; it never describes:

```json5
{
  version: 1,
  requestId: "0190f1c2-3a4b-7c5d-8e6f-000000000001", // a UUIDv7 the worker picks, one per request
  install: "ins_0190f1c2-3a4b-7c5d-8e6f-000000000001",
  fence: 7, // the lease fence the worker holds for the install
  intent: "int_0190f1c2-3a4b-7c5d-8e6f-000000000001",
  step: 0, // the step of the intent's plan, from 0
  // or { kind: "fill", source: "ord_…" or "whr_…" }, or { kind: "approvalMode" }
  authorization: { kind: "confirmation", id: "cnf_0190f1c2-3a4b-7c5d-8e6f-000000000001" },
  nonce: 41,
  gasLimit: "180000",
  // or { maxFeePerGas, maxPriorityFeePerGas } on a chain of EIP-1559 transactions; decimal wei
  fees: { gasPrice: "1000000000" },
  replaces: "speedUp", // or "cancel"; absent on a step's first transaction
}
```

Every answer is a JSON object with `version: 1`, the request's `requestId` and an `outcome`, and
the Cloud client maps each outcome onto the `Signer` port of `@binference/chain`
([decision 0425](../DECISIONS.md#d0425)):

| `outcome`    | HTTP | Its other fields                                                                                                  | On the `Signer` port                                    |
| ------------ | ---- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `signed`     | 200  | `tx`: `chain` (CAIP-2), `raw` and `hash`, both `0x` and hex                                                       | The signed transaction                                  |
| `refused`    | 200  | `reason`, below                                                                                                   | `refused`; `unknown_wallet` for that reason             |
| `over_sums`  | 200  | `chain`, `asset` (CAIP-19), `capBase`, `usedBase` and `askedBase` as decimal base units, `roomAtMs` (section 8.4) | `over_sums`, a refusal the port gains                   |
| `locked`     | 200  | `reason`: `breaker` (section 8.6), `key_check` (section 8.1) or `privy_app` (Privy refused the app secret)        | `locked`, a refusal the port gains                      |
| `lease_lost` | 200  | none                                                                                                              | Throws `store.lease_lost`: the worker stops the install |
| `down`       | 503  | `reason`: `store` (the Cloud database), `kms` or `privy`                                                          | Throws `custody.signer_down`                            |

```json5
{
  version: 1,
  requestId: "0190f1c2-3a4b-7c5d-8e6f-000000000001",
  outcome: "over_sums",
  chain: "eip155:56",
  asset: "eip155:56/slip44:714", // the native coin's sum
  capBase: "10000000000000000000",
  usedBase: "9500000000000000000", // reserved in the window before this request
  askedBase: "1000000000000000000", // what this request would add
  roomAtMs: 1767225600000, // when enough of the window's reservations age out
}
```

A refusal's `reason` is one of `rule_1` to `rule_6` (section 5.2), `malformed`, `unknown_wallet`,
`intent_state` (the intent is not live and `executing`), `no_authorization`, `authorization_ended`,
`terms_changed` (the terms hash worked out again differs from the authorization's), `nonce_held`
and `privy_refused` (Privy refused it: the ceiling, or the user removed bInference's signer).
`GET /v1/ready` answers 200 once the read-back of section 8.1 matched, and 503 before.

The service checks a request in this order, and the first check that fails answers:

1. The certificate, then the request's schema and version. A request id seen before from this
   worker answers its first answer.
2. In one serializable transaction on the Cloud database, which reads the install's rows and
   writes only the `signer` schema: the breaker; the lease, whose rows must exist and each name the
   certificate's worker and the request's fence and not have expired by the database's clock; the
   intent, live and `executing`, and its wallet; the authorization, from the install's rows; the
   transaction, built from the plan's step and the request's nonce, gas limit, fees and
   replacement; the hard rules; the user's sums, which it reserves. Then it commits.
3. Outside any transaction: the KMS signs the Privy request's payload, the service sends it to
   Privy with the app secret and the request id as Privy's idempotency key, and checks that the
   signed transaction Privy returns is the one it built.
4. It reads the lease again. A worker that lost it gets `lease_lost`, the signature goes to no
   one, and the reservation is released.
5. It marks the reservation signed, writes the audit line, and answers `signed`.

A worker stores the signed transaction before it sends it, as the executor does (spec 6, section
6). A worker that lost its lease after the service's second read is refused by its own store's
fence ([decision 0418](../DECISIONS.md#d0418)), so it never sends.

<a id="section-8-4"></a>

### 8.4 Each user's 24-hour sums

Privy allows 10 aggregations per app and one Cloud app serves every user, so the signer service
keeps each user's 24-hour sums, which self-hosted keeps in Privy's caps (section 4). Privy's
app-wide caps stay one Cloud-wide backstop ([decision 0422](../DECISIONS.md#d0422)).

- **What counts,** per install, which is one user's, and per chain, as Privy's caps count it:

  | Sum                                                         | Counts                                                                                                                      | Cap at the default $1,000              |
  | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
  | The chain's native coin                                     | The value of every transaction the service signs on the chain, sends to saved addresses among them; a cancel counts nothing | 10 BNB on BSC                          |
  | Each token the chain caps (WBNB, USDT, USDC and ETH on BSC) | The amount of every approval of the token                                                                                   | 10 WBNB, 1,000 USDT, 1,000 USDC, 1 ETH |

- **Sizes.** Each cap is the install's 24-hour cap in dollars at its asset's floor price, as
  `binference ceiling set --day-cap-usd` sizes self-hosted's ([decision
  0151](../DECISIONS.md#d0151)): $100 a BNB or WBNB, $1 a stablecoin, $1,000 an ETH. The dollar
  cap lives in the install's `custody` record, $1,000 by default, twice the default rolling day
  limit, and only binference.io writes it (section 8.5).
- **A Cloud-wide maximum.** During the beta no user's dollar cap passes $5,000 a day. The maximum is a
  setting of the Cloud deploy, which the signer service and binference.io read at start; no user,
  worker or install row can change it. binference.io refuses a higher cap, and the service sizes
  each sum from the smaller of the install's cap and the maximum, so a row written past it never
  widens a sum.
- **Window.** A reservation counts while it is younger than 24 hours by the database's clock.
- **Reserve first.** In the check transaction (section 8.3, step 2), the service sums the
  install's reservations of the window for each sum the transaction counts towards, refuses with
  `over_sums` when one would pass its cap, and writes the reservation before the key signs, so a
  crash never signs uncounted. `roomAtMs` says when enough of the window's reservations age out
  for this one to pass. Only what Privy's caps refuse is refused: a call whose native value would
  pass the chain's sum, and an approval that would pass its token's. A send to the rescue address
  or a saved address, and a cancel, are never refused, so a rescue always leaves
  ([decision 0426](../DECISIONS.md#d0426)).
- **One nonce, one reservation.** A reservation belongs to one wallet's nonce on one chain and to
  one intent's step. A repeat of the request, a speed-up or the step's cancel reuses it, counting
  the larger of the two amounts of each sum. Another intent's step at that nonce is refused with
  `nonce_held` while the intent that holds the nonce has not ended. Once it ended, dropped, failed
  or cancelled, the next step at that nonce takes a reservation of its own, as the wallet queue
  hands a dropped step's nonce on ([decision 0115](../DECISIONS.md#d0115)), and both reservations
  count their 24 hours. The self-hosted signer agrees: it keeps no nonce of its own, checks only
  that a speed-up or a cancel repeats or cancels the step it replaces (section 5.2, rule 6), and
  leaves each nonce to the wallet queue.
- **Release.** A reservation is released only when no signature left the service: Privy refused
  and signed nothing, the service withheld the signature after the lease's second read, or a check
  after the reservation failed. A signature that left counts for 24 hours, landed or not, as
  Privy's caps count it, and a cancel does not release the step it cancels.
- **Store.** The service's own schema, `signer`, in the Cloud database, owned by the migrator.
  `binference_signer` alone reads and writes it, and no other role holds a grant on it:

  | Table                 | Columns                                                                                                                                                                                                                                                                                                           | Keys                                                                                                           |
  | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
  | `signer.reservations` | `id`, `install_id`, `chain`, `account`, `nonce`, `intent_id`, `step`, `native_base` and `token_base` (`numeric(78,0)`), `token` (CAIP-19, or NULL), `state` (`reserved`, `signed`, `released`), `tx_hash` (the last signature at the nonce), `request_id`, `worker_id`, `reserved_at`, `signed_at`, `released_at` | Unique `(chain, account, nonce, intent_id, step)` where `state` is not `released`; `(install_id, reserved_at)` |
  | `signer.answers`      | `worker_id`, `request_id`, `body_sha256`, `answer` (JSON), `answered_at`                                                                                                                                                                                                                                          | Primary key `(worker_id, request_id)`; removed after 24 hours                                                  |
  | `signer.audit`        | Section 8.7; insert only                                                                                                                                                                                                                                                                                          | `(install_id, at)`                                                                                             |

  With the store out of reach the service signs nothing and answers `down` with `store`.

- **The user is told.** The worker's engine ends the intent as one a signer refused (spec 6,
  section 7, item 4) and raises `notice.daySums` ([spec 4, section
  4](cards-and-messages.md#section-4)), which names the asset, the chain, the cap, what is used
  and when room frees, and says to raise the cap on binference.io.
  Each agent's own rolling cap in the engine, half the dollar cap by default, refuses first while
  one agent trades; the sums bind across all of a user's agents, and when something passed the
  engine.

<a id="section-8-5"></a>

### 8.5 Owner actions only on binference.io

On bInference Cloud the agent's owner is a signed-in user whose Privy account owns the wallets, and
there is no owner key. Every action that needs the owner key on self-hosted happens only on
binference.io, in Privy's own window, under the user's Privy sign-in, which signs the change as the
wallet's owner ([decision 0423](../DECISIONS.md#d0423)):

| Self-hosted, with the owner key or at the terminal                | On binference.io                                              |
| ----------------------------------------------------------------- | ------------------------------------------------------------- |
| `safety/setRescueAddress`, `safety/cancelRescueChange`            | Set or cancel the rescue address, with the same 24-hour wait  |
| `ceiling/set`: venues, the per-transaction cap, `--day-cap-usd`   | Change the ceiling; the dollar cap also sizes the user's sums |
| `binference address add`, and a removal that rewrites the ceiling | Save or remove an address                                     |
| `binference wallet create`, `--launch`, `--bridge`                | Make a wallet, a launch wallet or a bridge wallet             |
| `binference wallet export`                                        | Export a wallet's key, sealed to the user's browser           |
| `binference signer revoke`                                        | Remove bInference's signer service from the wallets           |
| `identity/allow`                                                  | Let the agent register its identity                           |
| `binference live`, with the typed disclaimer                      | Go live, typing the disclaimer on binference.io               |

An owner action asked anywhere else, from the official bot, the console's chat, the agent or an MCP
client, is refused with the step to take on binference.io. Without them the engine still trades
inside the ceiling and the limits, makes limits stricter, freezes, rescues to the rescue address in
effect, revokes approvals and switches to paper, each with the taps self-hosted asks. It never
writes a wallet, a ceiling, the custody record, the address book or the rescue fields of `safety`,
and never moves an agent to live: its database role and the trigger on `agents` refuse it (spec
3, section 6.6). Turning auto mode on is the user's own tap, which only the ingress writes
([decision 0421](../DECISIONS.md#d0421)), so the signer service can rely on it.

<a id="section-8-6"></a>

### 8.6 The breaker

bInference Cloud's breaker freezes every Cloud agent at once ([ARCHITECTURE.md section
30](../ARCHITECTURE.md#section-30), [decision 0424](../DECISIONS.md#d0424)):

- It is one row of the shared schema, `cloud.breaker`: `pulled` (0 or 1), `changed_at`,
  `changed_by`, `reason` and `version`. Only the role `binference_ops` may update it, and only the
  operations control, under the sign-in of bInference's owner with a second factor, connects as
  it. bInference's owner, the person who runs bInference and not an agent's owner, alone pulls and
  lifts it.
- It keeps rescues, as a freeze does. While it is pulled, the signer service answers `locked` with
  `breaker` to every request but a step of a rescue intent that pays the rescue address in effect,
  which only binference.io sets, with that rescue's speed-ups and cancel. A row it cannot read
  answers `down` with `store`. A worker that missed the breaker still signs nothing but a rescue.
- The workers read it too and freeze every agent they hold, with a freeze's rules: everything
  unsigned is cancelled but a rescue, which goes on, and a sent transaction finishes or is dropped
  on its own (decisions [0093](../DECISIONS.md#d0093) and [0099](../DECISIONS.md#d0099)). The
  user's way out stays open: a rescue moves every wallet's funds to their rescue address. Lifting
  the breaker ends only its own freeze; each user's own freeze stays.
- The engine each worker composes follows the row through the `BreakerSource` port, once at its
  start and each second after, and holds the install by a mark of its own on the `safety` row,
  apart from the user's freeze; while it holds, the engine refuses an unfreeze and every proposal
  but a rescue's, and tells the user at the pull and at the lift (decisions
  [0439](../DECISIONS.md#d0439) to [0441](../DECISIONS.md#d0441);
  [spec 1, section 7.17](protocol.md#section-7-17)).
- Refusing everything while it is pulled, a rescue among them, was weighed and rejected: a user
  could then reach their funds only through Privy itself.

<a id="section-8-7"></a>

### 8.7 Audit and failure

- **Once per request** ([decision 0425](../DECISIONS.md#d0425)). The service keeps each answer for
  24 hours under the worker's id and the request id, and answers a repeat with the first answer; a
  repeat with another body is refused as `malformed`. A lost answer costs a repeat, never a second
  signature.
- **Retries.** The client repeats a request only after `down` or no answer within 30 seconds, with
  the same request id, and only while the intent's authorization still allows a signature: a
  confirmation before its end, a fill grant within its 60 seconds, an auto grant while the mode
  holds, and a cancel within decision 0116's minute. It never repeats another outcome, and never
  past the authorization's end; the engine then ends the intent as a step it could not sign (spec
  6, section 7, item 4).
- **What each outcome does** in the worker: `signed` is stored, then sent; `refused` ends the
  intent with `notice.signerRefused`, naming the reason; `over_sums` ends it as a step never
  signed, with the reason `day_sums` and `notice.daySums`; `locked` ends it the same way, with the
  reason `signer_locked` and the notice of an unsigned step (spec 6, section 7, item 4,
  [decision 0427](../DECISIONS.md#d0427)); neither is asked again but by a rescue's own tries;
  `lease_lost` stops the install; `down` is repeated as above.
- **The audit line.** Each request leaves one row in `signer.audit`, which the service inserts and
  never changes: the time by the database's clock, the request id, the worker id and fence, the
  install, agent, intent, step and wallet, the chain, nonce and replacement, the authorization's
  kind and id, the outcome with its reason or rule, each sum before and after, the signed
  transaction's hash, Privy's request id, and how long each part took. No key, signature, app
  secret, raw transaction or calldata goes in it; calldata goes in as its SHA-256.
