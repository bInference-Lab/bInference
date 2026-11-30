# Spec 6: the intent state machine

Status: accepted on 2026-10-06 ([decision 0093](../DECISIONS.md#d0093)), amended by decisions
[0099](../DECISIONS.md#d0099), [0100](../DECISIONS.md#d0100), [0101](../DECISIONS.md#d0101),
[0102](../DECISIONS.md#d0102), [0103](../DECISIONS.md#d0103), [0109](../DECISIONS.md#d0109),
[0115](../DECISIONS.md#d0115), [0116](../DECISIONS.md#d0116), [0120](../DECISIONS.md#d0120) and 0121
to 0126 ([0121](../DECISIONS.md#d0121), [0122](../DECISIONS.md#d0122), [0123](../DECISIONS.md#d0123),
[0124](../DECISIONS.md#d0124), [0125](../DECISIONS.md#d0125), [0126](../DECISIONS.md#d0126)),
[0127](../DECISIONS.md#d0127), [0128](../DECISIONS.md#d0128), 0143 to 0147
([0143](../DECISIONS.md#d0143), [0144](../DECISIONS.md#d0144), [0145](../DECISIONS.md#d0145),
[0146](../DECISIONS.md#d0146), [0147](../DECISIONS.md#d0147)), [0157](../DECISIONS.md#d0157)
[0179](../DECISIONS.md#d0179), [0189](../DECISIONS.md#d0189), [0190](../DECISIONS.md#d0190), [0195](../DECISIONS.md#d0195), [0210](../DECISIONS.md#d0210), [0211](../DECISIONS.md#d0211), [0234](../DECISIONS.md#d0234), [0296](../DECISIONS.md#d0296), [0297](../DECISIONS.md#d0297) and [0299](../DECISIONS.md#d0299). Accepted by the owner on 2026-10-12: a token launch refused in
paper mode (section 4), the place of a `buy` or `sell`, exit orders on one position, including one
whose position another sale emptied, and a copy order's own skip (section 5), and invariants 11
to 13. Accepted by the owner on 2026-10-30: sends by name, staking with its caps and
auto mode, bridges with their delivery read, and webhook rule cards (sections 3 to 5), and
invariants 18 to 20.

An intent is one action the owner may confirm: a swap, a send, a stake, a rescue, an unfreeze, an
order fill. It
moves through fixed states under one owner, the module `engine/src/intents/state-machine.ts`. No
other code writes an intent's state ([ENGINEERING.md principle 2](../ENGINEERING.md#section-1)).

<a id="section-1"></a>

## 1. Parts of an intent

- **The request**: what was asked (protocol spec 8.1), stored as given.
- **The plan**: one or more steps, each an unsigned transaction with its decoded effect. A swap with
  an approval has two steps: an exact approval, then the swap. A rescue has one step per token per
  wallet.
- **The card**: what the owner sees and confirms, in versions. A new quote with worse terms makes a
  new version ([rule 4](../ARCHITECTURE.md#rule-4)). Its terms hash is the SHA-256 of the intent,
  the card version, the request, the quote and the plan: what the card shows and what runs. A
  re-quote within the tolerance at the tap replaces the quote and the plan, and the confirmation
  stores the hash of the new ones, which every signature then carries
  ([decision 0144](../DECISIONS.md#d0144)). An auto grant's hash covers the same documents.
- **Transactions**: each step's signed transaction and its fate, in their own records (section 6).
- **Events**: every transition, appended to `intent_events` and the ledger (section 8).

<a id="section-2"></a>

## 2. States

| State                   | Meaning                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| `proposed`              | Stored; nothing checked yet                                                                       |
| `checked`               | Resolved and passed policy                                                                        |
| `quoted`                | A venue gave a quote and built the steps; the decode matches the request                          |
| `assessed`              | Token risk passed (or does not apply)                                                             |
| `simulated`             | The simulation's balance changes match the request                                                |
| `awaiting_confirmation` | A card is open on the owner's surfaces                                                            |
| `confirmed`             | The owner tapped, or an approved auto order or webhook rule authorized it                         |
| `executing`             | Steps are being signed and sent through the wallet queue                                          |
| `included`              | Every step is in a block                                                                          |
| `finalized`             | Every step's block is final: at or below the chain's `finalized` block (the chain family decides) |
| `reconciled`            | Fills decoded, positions and P&L updated, ledger closed. Terminal.                                |
| `paper_filled`          | Paper mode: filled at the confirmed quote; nothing was signed. Terminal.                          |
| `rejected_policy`       | Policy refused it. Terminal.                                                                      |
| `risk_blocked`          | Token risk refused it. Terminal.                                                                  |
| `failed_check`          | Quote, build, decode or simulation failed. Terminal.                                              |
| `denied`                | The owner tapped Cancel. Terminal.                                                                |
| `expired`               | No answer before the card expired. Terminal.                                                      |
| `cancelled`             | Withdrawn before any signature: by the proposer, a freeze, a stop or an unsigned step. Terminal.  |
| `failed_onchain`        | A step reverted, was replaced by a cancel, or was dropped. Terminal.                              |
| `unknown_after_send`    | A step's fate is unknown after a crash; reconciliation is running                                 |

`unknown_after_send` is not terminal: it ends in `reconciled` or `failed_onchain` (section 7).

<a id="section-3"></a>

## 3. Transitions

These rows are the only ways an intent moves. Guards are checked inside the same database
transaction as the write ([ENGINEERING.md section 10](../ENGINEERING.md#section-10)).

| From                         | To                      | Trigger                                                                                              | Guard                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (none)                       | `proposed`              | `intent/propose`, an order fill, a webhook alert, `safety/rescue`, `safety/unfreeze`, `order/create` | args valid; agent exists and is not archived; a rescue is stored live in either mode ([decision 0100](../DECISIONS.md#d0100)), and so is an unfreeze ([decision 0128](../DECISIONS.md#d0128))                                                                                                                                                                   |
| `proposed`                   | `checked`               | resolve and policy                                                                                   | every policy rule passes (section 4)                                                                                                                                                                                                                                                                                                                            |
| `proposed`                   | `rejected_policy`       | resolve and policy                                                                                   | a policy rule fails; the reason is stored                                                                                                                                                                                                                                                                                                                       |
| `proposed`                   | `failed_check`          | resolve                                                                                              | a send's `.bnb` name does not resolve (`name_unresolved`) or resolves to a contract (`name_contract`); nothing is quoted ([spec 1, section 7.3](protocol.md#section-7-3))                                                                                                                                                                                       |
| `checked`                    | `quoted`                | venue quote and build                                                                                | decode matches: `to` among the venue's declared contracts, recipient is the agent's own wallet (or the confirmed send target), amounts match, minimum out at least the policy's, deadline at most 60 s                                                                                                                                                          |
| `checked`                    | `failed_check`          | venue quote and build                                                                                | no route, venue down, or decode mismatch; for a token launch a fault or a stop once its upload began, `upload_lost` with `notice.launchStopped`, at once or at the startup's repair ([decision 0237](../DECISIONS.md#d0237))                                                                                                                                    |
| `quoted`                     | `assessed`              | risk check                                                                                           | token verified, or every risk source passes ([decision 0112](../DECISIONS.md#d0112))                                                                                                                                                                                                                                                                            |
| `quoted`                     | `risk_blocked`          | risk check                                                                                           | a hard flag, or sources down for an unknown token                                                                                                                                                                                                                                                                                                               |
| `quoted`                     | `assessed`              | the launchpad reports the pin                                                                        | a token launch, which leaves `quoted` this way alone: the risk check never moves it ([decision 0234](../DECISIONS.md#d0234))                                                                                                                                                                                                                                    |
| `quoted`                     | `failed_check`          | the launchpad reports a failed pin, or the pin wait ends                                             | a token launch; the reason `pin_failed` or `pin_timeout` is stored and the owner gets `notice.launchStopped` ([decision 0234](../DECISIONS.md#d0234))                                                                                                                                                                                                           |
| `quoted`                     | `failed_check`          | simulation of the chosen route                                                                       | it reverted, or its effects differ; the risk check never runs on it ([decision 0145](../DECISIONS.md#d0145))                                                                                                                                                                                                                                                    |
| `assessed`                   | `simulated`             | `eth_simulateV1` with transfer tracing                                                               | net balance changes match the request; no other outflow or approval. A paper sale of a token no simulation can hold passes as an estimate ([decision 0114](../DECISIONS.md#d0114))                                                                                                                                                                              |
| `assessed`                   | `failed_check`          | simulation                                                                                           | reverted, or effects differ; for a token launch also a token address that holds code before its create call ([decision 0238](../DECISIONS.md#d0238))                                                                                                                                                                                                            |
| `simulated`                  | `awaiting_confirmation` | card opened                                                                                          | not authorized by an order, a rule, the rescue's own tap or the auto mode                                                                                                                                                                                                                                                                                       |
| `simulated`                  | `confirmed`             | authorization present                                                                                | `authorizedBy` names an active order or webhook rule whose bounds hold, or the agent's auto mode and the intent passes section 5's auto test                                                                                                                                                                                                                    |
| `simulated`                  | `failed_check`          | authorization present                                                                                | a fill whose order or rule no longer holds, or whose quote breaks one of its bounds: the first it breaks is stored as the reason ([decision 0195](../DECISIONS.md#d0195))                                                                                                                                                                                       |
| `assessed`, `simulated`      | `failed_check`          | the launch's card would close in under 30 s                                                          | a token launch whose signed create call lapses, followed late or after a stop: its card, as its card rules close it 20 seconds before the lapse, would stay open less than 30 seconds (`create_lapsing`); nothing is simulated or shown, and the owner gets `notice.launchStopped` ([decision 0479](../DECISIONS.md#d0479))                                     |
| `awaiting_confirmation`      | `awaiting_confirmation` | tap with a stale quote                                                                               | quote older than 10 s: re-quote and re-simulate; a minimum out worse by more than 0.5% opens card version n+1                                                                                                                                                                                                                                                   |
| `awaiting_confirmation`      | `confirmed`             | tap Confirm, `intent/confirm`                                                                        | the card version tapped is the current one; the card has not expired; the rolling cap still holds ([decision 0136](../DECISIONS.md#d0136))                                                                                                                                                                                                                      |
| `awaiting_confirmation`      | `denied`                | tap Cancel, `intent/deny`                                                                            |                                                                                                                                                                                                                                                                                                                                                                 |
| `awaiting_confirmation`      | `expired`               | card timer                                                                                           | 60 s for trades; 10 min for sends, staking, bridges, rescue, unfreezes, auto orders, identity, token launches and approval revokes; a token launch whose create call lapses, at the lapse less 20 s if sooner ([decision 0479](../DECISIONS.md#d0479))                                                                                                          |
| `confirmed`                  | `expired`               | the executor finds its authorization ran out                                                         | the confirmation, the auto grant or a fill's grant expired before a queue took it, so nothing was signed; the owner gets `notice.confirmationLapsed` ([decision 0120](../DECISIONS.md#d0120))                                                                                                                                                                   |
| `confirmed`                  | `awaiting_confirmation` | the fee wait outlasted the confirmation                                                              | a tapped intent held while the fee per gas was above the cap, its confirmation run out: card version n+1, and `notice.feeAboveCap` ([decision 0143](../DECISIONS.md#d0143))                                                                                                                                                                                     |
| `confirmed`                  | `failed_check`          | the fee wait outlasted the confirmation                                                              | a token launch whose signed create call lapses too soon for a new card version (`create_lapsing`): nothing is signed, and the owner gets `notice.launchStopped` in the place of `notice.feeAboveCap` ([decision 0479](../DECISIONS.md#d0479))                                                                                                                   |
| any state before `executing` | `cancelled`             | `intent/cancel`, freeze, engine stopping                                                             | not yet signed; a freeze leaves a rescue alone ([decision 0099](../DECISIONS.md#d0099)); a token launch a stop left in `assessed` or `simulated` once its pin wait and a card's life have passed is cancelled as engine stopping, with `notice.launchStopped` ([decision 0237](../DECISIONS.md#d0237))                                                          |
| `confirmed`                  | `paper_filled`          | paper mode                                                                                           | a paper intent, which a rescue never is ([decision 0100](../DECISIONS.md#d0100))                                                                                                                                                                                                                                                                                |
| `confirmed`                  | `failed_check`          | paper mode, at the fill                                                                              | the paper portfolio holds less of a sale's or a swap's input than its confirmed quote spends; the reason `nothing_to_sell` is stored, and nothing moves                                                                                                                                                                                                         |
| `confirmed`                  | `failed_check`          | wallet queue takes it                                                                                | a launch wallet's curve trade whose launch its launchpad cannot read now (`launch_unread`), or whose launchpad no longer holds the token on that curve (`launch_moved`); nothing is signed and the owner gets `notice.launchUnsent` ([decision 0218](../DECISIONS.md#d0218))                                                                                    |
| `confirmed`                  | `failed_check`          | wallet queue takes it                                                                                | a send by name whose name, read again, points elsewhere than its card or nowhere (`name_moved`); nothing is signed and the owner gets `notice.nameMoved`                                                                                                                                                                                                        |
| `confirmed`                  | `failed_check`          | wallet queue takes it                                                                                | an identity registration whose wallet holds an identity now (`identity_exists`), whose registry reports an untested version (`registry_changed`) or whose stored call no longer decodes as its card's (`decode_mismatch`); nothing is signed ([decision 0335](../DECISIONS.md#d0335))                                                                           |
| `confirmed`                  | `failed_check`          | wallet queue takes it                                                                                | a staking move whose venue, planned again, refuses it with one of its check reasons (a validator jailed since the card `validator_jailed`), plans another move than the card's (`decode_mismatch`), or an unstake of more of the venue's receipt units than the wallet holds now (`exceeds_staked`); nothing is signed ([decision 0327](../DECISIONS.md#d0327)) |
| `confirmed`                  | `executing`             | wallet queue takes it                                                                                | the agent is live, or the intent is a rescue; the confirmation record exists and is unexpired; the policy still passes (rechecked)                                                                                                                                                                                                                              |
| `confirmed`                  | `reconciled`            | the unfreeze is written                                                                              | an unfreeze: the agents its card named, and the install for a whole-install unfreeze, are unfrozen in the same write ([decision 0128](../DECISIONS.md#d0128))                                                                                                                                                                                                   |
| `confirmed`                  | `reconciled`            | the auto order is written                                                                            | an `autoOrder`: its order moved to `active`, or ended, in its own write ([decision 0189](../DECISIONS.md#d0189)); a `webhookRule` the same for its rule ([decision 0299](../DECISIONS.md#d0299))                                                                                                                                                                |
| `confirmed`                  | `failed_check`          | the config change is applied                                                                         | a `configChange` whose card named a key that moved since (`config_moved`), or a patch the config no longer takes (`config_invalid`); nothing is written ([decision 0393](../DECISIONS.md#d0393))                                                                                                                                                                |
| `confirmed`                  | `reconciled`            | the config change is applied                                                                         | a `configChange`: its patch is written, journaled and announced                                                                                                                                                                                                                                                                                                 |
| `executing`                  | `included`              | every step's receipt seen                                                                            | every receipt has status 1                                                                                                                                                                                                                                                                                                                                      |
| `executing`                  | `failed_onchain`        | a step's receipt has status 0, or a step was cancelled (section 6)                                   | the reason `reverted` or `stuck_cancelled` is stored; later steps are not sent                                                                                                                                                                                                                                                                                  |
| `executing`                  | `unknown_after_send`    | startup finds a sent step with no known fate                                                         |                                                                                                                                                                                                                                                                                                                                                                 |
| `unknown_after_send`         | `executing`             | reconciliation finds the step's transaction                                                          | the transaction at its nonce is ours (section 7)                                                                                                                                                                                                                                                                                                                |
| `executing`                  | `failed_onchain`        | a stuck step is dropped (section 6)                                                                  | the reason `stuck_dropped` is stored; the owner gets `notice.stepDropped`, or `notice.stepDroppedPartWay` once an earlier step landed ([decision 0115](../DECISIONS.md#d0115))                                                                                                                                                                                  |
| `unknown_after_send`         | `failed_onchain`        | reconciliation finds another transaction                                                             | another transaction used the step's nonce (section 7); the reason `nonce_taken` is stored, with an alarm notice                                                                                                                                                                                                                                                 |
| `executing`                  | `cancelled`             | a step taken was never signed, and nothing will sign it                                              | no step was signed before it ([decision 0109](../DECISIONS.md#d0109)); the owner gets `notice.notSigned`                                                                                                                                                                                                                                                        |
| `executing`                  | `failed_onchain`        | a step taken was never signed, and nothing will sign it                                              | an earlier step landed; the reason `step_unsent` is stored and the owner gets `notice.stepUnsent` ([decision 0109](../DECISIONS.md#d0109)); a rescue retries instead                                                                                                                                                                                            |
| `included`                   | `finalized`             | finality                                                                                             | the last step's block is final                                                                                                                                                                                                                                                                                                                                  |
| `included`                   | `executing`             | a reorg removes a step's block before it is final                                                    |                                                                                                                                                                                                                                                                                                                                                                 |
| `finalized`                  | `reconciled`            | reconciliation; for a bridge, its delivery or refund read (section 5)                                | fills decoded and compared with the simulation; a difference above 1% raises an alarm notice but still reconciles                                                                                                                                                                                                                                               |

The deadline check of `checked → quoted` passes a trade call that carries no deadline only from a
venue that declares its calls on the chain carry none, such as a launchpad's curve call; its
minimum out still binds it ([decision 0180](../DECISIONS.md#d0180)). A token launch's first buy
passes with no minimum in its create call only from a launcher that declares its first buy runs
inside that call and carries none; the simulation before the card holds it to its minimum
([decision 0270](../DECISIONS.md#d0270)). A launch's create call that writes its description and
links on chain must write the card's, each link at its site, and a launch whose name, symbol,
description or a link is over the bytes its launchpad's create call takes is refused when it is
proposed ([decision 0275](../DECISIONS.md#d0275)).

The same step's declared-contract check also passes a call or an approval to a contract of the
token's own launch, such as its curve, when its launchpad declares such contracts and its curve read
named that one for the token ([decision 0212](../DECISIONS.md#d0212)).

Nothing leaves a terminal state. A freeze never interrupts `executing`: a running transaction is
finished, never cut in half. A live order fill whose first step landed signs and sends its later
steps under a freeze, so a sale's swap follows its approval; one whose later step can no longer be
signed, as its grant ran out or its order ended, resets the approval it left to 0 instead
([decision 0211](../DECISIONS.md#d0211)). A freeze never cancels a rescue either (section 5).

bInference Cloud's breaker freezes every agent of the install with the same moves, by a mark of its
own that a lift ends without ending the owner's freeze
([decision 0440](../DECISIONS.md#d0440)). While it holds, the signer service signs only a rescue's
steps, so a later step of an executing intent is refused and ends as one never signed
([decision 0427](../DECISIONS.md#d0427)), and a speed-up or a cancel it refuses hands its step over
(section 6).

<a id="section-4"></a>

## 4. Policy reasons

The reason stored with `rejected_policy` is one of:

| Reason                 | When                                                                                                                                                                                                            |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `breaker`              | bInference Cloud's breaker holds the install: every intent but a rescue, an approval revoke and a paper intent among them ([decision 0441](../DECISIONS.md#d0441))                                              |
| `frozen`               | The agent or the install is frozen; an approval revoke passes ([decision 0312](../DECISIONS.md#d0312))                                                                                                          |
| `paper_only`           | A live-only action (a send, an approval revoke, a bridge, identity, a token launch) while in paper mode. Never a rescue, which runs live in either mode ([decision 0100](../DECISIONS.md#d0100))                |
| `per_trade_cap`        | USD value above the per-trade cap; a stake counts at its value, an unstake and a claim never ([decision 0296](../DECISIONS.md#d0296))                                                                           |
| `ceiling`              | Above the wallet's Privy policy, which only the owner can raise ([decision 0085](../DECISIONS.md#d0085), spec 5)                                                                                                |
| `daily_cap`            | The rolling 24 hours would pass the cap ([decision 0046](../DECISIONS.md#d0046)), each confirmation counted at its judged value ([decision 0136](../DECISIONS.md#d0136))                                        |
| `gas_reserve`          | The wallet would drop below its reserve ([decision 0045](../DECISIONS.md#d0045))                                                                                                                                |
| `slippage`             | Requested slippage above the agent's maximum                                                                                                                                                                    |
| `price_impact`         | Quoted impact above the maximum (checked after quoting; the intent moves to `failed_check` with this reason)                                                                                                    |
| `tax`                  | Token tax above the maximum. No source gives the policy a token's tax, so no intent stores this reason yet: the risk step measures the tax and refuses with `high_tax` ([decision 0113](../DECISIONS.md#d0113)) |
| `venue_off`            | The venue is not allowed for this agent                                                                                                                                                                         |
| `token_denied`         | The intent buys or receives a token on the deny list, or moves one missing from a set allow list. Selling a denied token passes, but always opens a card ([decision 0101](../DECISIONS.md#d0101))               |
| `send_level`           | The send target is not allowed at the current send level                                                                                                                                                        |
| `outside_content_send` | A send or bridge proposed in a turn with the outside-content mark, to an address not in the address book; it comes before `unsaved_address` ([decision 0310](../DECISIONS.md#d0310))                            |
| `unsaved_address`      | The send target is neither the rescue address nor a saved address ([decision 0091](../DECISIONS.md#d0091)); saving one needs the owner key                                                                      |
| `validator_jailed`     | A stake names a validator StakeHub lists as jailed; an unstake or a claim from one passes. Jailed after the card, the wallet queue stores it with `failed_check`                                                |
| `no_price`             | No USD value could be found ([decision 0059](../DECISIONS.md#d0059)); a launch's first buy may take the owner's value ([decision 0478](../DECISIONS.md#d0478))                                                  |

Risk reasons for `risk_blocked`: `honeypot`, `cannot_sell`, `hidden_owner`, `snipe_tax` (a buy
whose quote names a launch-window tax above the agent's maximum tax,
[decision 0213](../DECISIONS.md#d0213)), `high_tax` (a leg's tax above the maximum on the token's
own tax, a buy's whatever its pool fee, [decision 0219](../DECISIONS.md#d0219)), `high_pool_fee` (a buy above the maximum only with the fee its route's pool hooks keep,
counted once, [decision 0215](../DECISIONS.md#d0215), on a token with no buy tax of its own),
`high_tax_with_pool_fee` (the same with the token's buy tax and the fee together,
[decision 0216](../DECISIONS.md#d0216)), `low_liquidity`, `sources_down`, `blacklisted`.

Check reasons for `failed_check`: `name_unresolved` and `name_contract` at the resolve step, and
`name_moved` when the queue takes a send by name; at the staking venue's quote, before any card
and in the venue's own order ([decision 0324](../DECISIONS.md#d0324)): `staking_paused` (the venue
takes no move now), `wallet_blocked` (the venue refuses the wallet), `validator_unknown` (the venue
lists no such validator), `below_min_stake` (a stake under the venue's least), `nothing_staked` (an
unstake from a validator the wallet holds nothing with), `exceeds_staked` (an unstake of more than
the stake is worth), `nothing_to_claim` (a claim with nothing ready) and `claim_unpayable` (a claim
the venue would pay in a way the wallet's code cannot receive); `stake_over_ceiling` (a stake above
what the wallet's stored ceiling lets one stake carry, [decision 0327](../DECISIONS.md#d0327)) after
the venue's plan, before any card; and the venue's reasons again when the wallet queue takes a
staking move;
`spender_unlisted` (an approval revoke whose spender the chain registry does not list,
[decision 0309](../DECISIONS.md#d0309)) at its quote, before any card; for an identity
registration, `registry_changed` (its registry reports another version than binference was
tested with) and `identity_ceiling` (its main wallet's ceiling does not allow the registry's call)
at its quote, before any card, and `identity_exists` and `registry_changed` again when the
wallet queue takes it ([decision 0335](../DECISIONS.md#d0335)); `no_route`, `venue_down`, `decode_mismatch`,
`simulation_reverted`, `effects_differ`, `price_impact`, `nothing_to_sell` (a sale by share of a
token the wallet holds none of, or whose share rounds to zero; or a paper sale or swap whose paper
portfolio holds less of its input at the fill than its confirmed quote spends), `balance_unread` (a
sale by share, or an order's fill, whose balance read had no entry for the asset: no data, never
zero; [decision 0197](../DECISIONS.md#d0197)), `needs_launch_wallet` (a live buy or sale placed on a
curve whose launch has contracts of its own, from a wallet that is not the agent's live launch
wallet) and `launch_unread` (the curve read that picks the wallet failed), both after the policy
and before any quote; `launch_unread` and `launch_moved` again when the wallet queue takes a
launch wallet's curve trade whose launch it cannot read, or that left the curve
([decision 0218](../DECISIONS.md#d0218)); for a token launch, `needs_launch_wallet` from any wallet
but the agent's live launch wallet, `image_unreadable` (its picture is no PNG, JPEG or WebP of at
most 5 MiB, on a launchpad that uploads one or writes it into its create call, and for the latter
one whose header tells its size), `picture_too_large` (its picture is larger than the create call
of a launchpad that writes it in takes beside its words, or wider or taller than 1,024 pixels,
[decision 0279](../DECISIONS.md#d0279)), each before any upload, and `pin_failed` and
`pin_timeout` from `quoted`
([decision 0234](../DECISIONS.md#d0234)); `upload_lost` from `checked`, for a launch a fault or a
stop cut short once its upload began ([decision 0237](../DECISIONS.md#d0237)); `ceiling_lacks_call`
for a launch whose launch wallet's ceiling does not allow a call only a launch wallet makes on its
launchpad, such as its create call, or the sign-in its launchpad's API needs, before any upload
([decision 0271](../DECISIONS.md#d0271)); `sign_in_refused`, `sign_in_unfit`,
`sign_in_unsupported` and `sign_in_failed` from `checked`, for a launch whose launch wallet's
sign-in to its launchpad custody or the signer refused, whose launchpad asked a message its
template does not fit, whose custody signs no sign-in, or that got no answer at its upload
([decision 0477](../DECISIONS.md#d0477));
`own_wallet_recipient` for a launch whose launchpad worked out, at its quote or its build, a value
for a setting that must be outside the install that names one of its wallets, before the upload or
the card ([decision 0280](../DECISIONS.md#d0280)); `launch_paused` (its launchpad has paused new
launches), `start_unpriced` (its launchpad works out the starting market cap from the pair's USD
price, which binference lacks), `start_unreachable` (no starting price its launchpad can set fits
the starting market cap), `dry_run_failed` (its steps failed when run unsent at the latest
block) and `pair_closed` (its launchpad's API does not open launches against the pair now), each
from its launchpad's quote before any upload ([decision 0284](../DECISIONS.md#d0284)), as are
`gate_unavailable` (its launchpad no longer lets the gate's collection gate a launch),
`gate_not_held` (its gated first buy comes from a launch wallet that holds none of the gate's
collection), `dividend_token_refused` (its launchpad cannot pay dividends in that token against the
pair), `pair_refused` (its launchpad's curves do not trade against the pair, or it does not launch
against it now) and `first_buy_capped` (its launchpad would take only part of the first buy, naming
the most it would take) ([decision 0480](../DECISIONS.md#d0480));
`upload_region`, `upload_busy`, `upload_picture`, `upload_pair_closed`, `upload_settings` and
`upload_words` for a launch whose launchpad's API refused its upload for this machine or its
region, for too many requests, or for its picture, its raise, a setting or a word, before the card,
`create_lapsing` for one whose signed create call would leave its card open less than 30
seconds, and `raise_moved` for one whose launchpad's API signed it at a raise more than 5% from the
one it published or at which the first buy gets less than the card's least
([decision 0479](../DECISIONS.md#d0479)); for a bridge, after the policy and before any quote,
`ceiling_lacks_payee` (a main wallet's ceiling holds no bridge rule paying its recipient there),
`nothing_to_sell` or `balance_unread` for the amount it sends, `rescue_not_plain` (the rescue
address holds code on either chain), `recipient_not_wallet` (an entry a read finds to be a token's
own contract, a program or a token account) and `recipient_unread` (a read of its payee that
failed) ([decision 0318](../DECISIONS.md#d0318)), then `bridge_no_route`, `amount_too_low`,
`amount_too_high` or `bridge_liquidity` when no route answers, `swap_rate` when every quote on a
route filled by a swap keeps more than the route's cap by the swap's rate
([decision 0323](../DECISIONS.md#d0323)), `price_impact` when every quote keeps more than the
agent's slippage limit, and `decode_mismatch` for a deposit that differs from its
plan ([decision 0319](../DECISIONS.md#d0319)).

Fill reasons for `failed_check`, stored at a fill's authorization
([decision 0195](../DECISIONS.md#d0195)): `order_inactive` (its order is not active, has expired or
used its last fill), `fill_bounds` (it spends nothing, more than its size allows, trades another
token, wallet, mode or side than its order, or its quote's minimum gives up more of its expected
output than the order's maximum slippage, else the agent's for the pair), `worst_price` (its quote's price at its minimum out is worse than the order's worst
price, or nothing values it), `trigger_unconfirmed` (a thin pool's price fired it, and the quote's
own expected price does not meet the trigger), `daily_cap` (another confirmation took the
rolling cap's room after its policy step), `live_fills_off` (a live fill while live fills are
off, which the money path refuses on its own; [decision 0210](../DECISIONS.md#d0210)), and
`price_stale` (its trigger fired before a resume that came while it ran, so the order waits for
a price read after it; [decision 0268](../DECISIONS.md#d0268)).

An auto order's own rules can skip a fill before any intent is stored: `copy_daily_cap`, a copy
order's buy that would pass its daily cap for the leader; `engine_locked`, the engine is locked;
`live_fills_off`, a live order while live fills are off; `nothing_to_spend`, a buy whose size comes
to nothing; `fill_failed`, a fill that threw or ran past its 30-second deadline, whose unfinished intent is
cancelled unsigned ([decision 0197](../DECISIONS.md#d0197)), or a live fill never signed; `fill_lapsed`,
a live fill whose grant ran out before its wallet's queue took it
([decision 0210](../DECISIONS.md#d0210)); `owner_cancelled`, a fill the owner cancelled before it
was signed, which ends its order ([decision 0211](../DECISIONS.md#d0211)); `missed`, a DCA order's period that came while the
order could not buy, `late`, a DCA buy that reached the head of its agent's line past its period's
minute, and `fill_waiting`, a DCA buy that could not run behind a fill still settling, none ever
bought later ([decision 0246](../DECISIONS.md#d0246)); `late` too for a copy order's leader buy
whose block time is more than 60 seconds old at the head of its agent's line, `share_unread`, a
copy order's sale whose leader's share the leader watcher could not read, and `token_unreadable`,
a copy order's trade of a token whose decimals neither the registry nor its contract gives, and
`leader_unpriced`, a copy order's buy whose leader's spend nothing values in dollars, and
`copy_sale_lapsed`, a copy order's sale not sold within an hour of its leader's, `copy_too_small`,
a copy buy under $5, and `copy_hourly`, a copy order's eleventh buy within an hour
([decision 0260](../DECISIONS.md#d0260)); and `no_price`,
a size in dollars whose asset has no USD price. The skip is an
`order_fills` row with its reason, reported as `notice.skipped`, like a fill that policy or risk
refused.

Failure reasons for `failed_onchain`: `reverted` (a step's receipt has status 0), `stuck_cancelled`
and `stuck_dropped` (section 6, [decision 0115](../DECISIONS.md#d0115)), `nonce_taken` (section 7)
and `step_unsent` (a step never signed after an earlier one landed,
[decision 0109](../DECISIONS.md#d0109)).

<a id="section-5"></a>

## 5. Kinds with special paths

- **Auto order fills** start with `authorizedBy: { order }` and skip `awaiting_confirmation`. Every
  fill runs policy and risk again; a fill that fails is skipped and reported, and the order stays
  active unless its own rules end it ([ARCHITECTURE.md section 9](../ARCHITECTURE.md#section-9)).
  [Decision 0195](../DECISIONS.md#d0195) settles the rest:
  - A fill runs in its order's mode, keeps the order's outside-content mark and runs all the same,
    since the owner confirmed the order's card. The policy refuses a fill that sells a token on the
    deny list as `token_denied`.
  - A sale sized in dollars is sized at its trigger's price, then again at its own quote's price
    when that quote values it above its size; the check holds its value at the quote to its size
    ([decision 0197](../DECISIONS.md#d0197)).
  - At `simulated` it reads its order again and holds the chosen quote to the order's bounds, in
    the agent's line of confirmations with the rolling cap (section 9); a broken bound ends it
    `failed_check` with the fill reason (section 4).
  - A live order's fill is skipped with `live_fills_off` until the crash suite on fills passes, and
    a locked engine skips every fill with `engine_locked`.
  - One agent's fills run one at a time. The other side's USD price, which the check reads, is read
    before the fill enters its agent's line of confirmations. After a skip, an exit order tries again at the next
    confirmed price; a buy waits 15 seconds, the wait doubling up to 5 minutes, read from its fill
    rows. The owner hears a skip once per reason in a row, and `engine_locked` or `live_fills_off`
    once per agent until one of its orders fills ([decision 0197](../DECISIONS.md#d0197)).
  - A paper fill moves its intent to `paper_filled`, records the fill on its order and in
    `order_fills`, and ends the other exit orders of a position it emptied, in one write. The
    store refuses a `filled` row without its order's own move to one fill more, and a fill whose
    order cannot take it at the fill's own time fills nothing and is cancelled
    ([decision 0197](../DECISIONS.md#d0197)).
  - A fill's row carries the notices the owner hears of it, and a skip's row is written in the
    transaction that ends its intent. Notices are announced after the commit, and at the next
    start for any row not yet announced; the start also cancels, unsigned, each paper fill a stop
    left unfinished ([decision 0197](../DECISIONS.md#d0197)).
  - An order fills once unless it names more fills. One with a fill left waits after each fill
    until its condition stops holding at a confirmed price, and a trailing stop's highest price
    starts again; an exit order whose fill emptied its position ends with `position_closed`
    ([decision 0197](../DECISIONS.md#d0197)).
  - A live fill ([decision 0210](../DECISIONS.md#d0210)) signs under its fill grant (spec 5,
    rule 5), which binds the fill's terms to its order's confirmed card terms and to the fills its
    order had when the fill was proposed, stored with its authorization; the grant lasts 60
    seconds from the fill's confirmation. No fill of the agent starts while one of its live fills
    is `confirmed`, `executing`, `included`, `finalized` or `unknown_after_send`, after a restart
    too, and the fill runner never cancels a live fill the executor took. The move to
    `reconciled` writes the order's `fill_landed` move, the fill's `filled` row and the end of the
    other exit orders of a position it emptied, in one write: a fill that landed counts on its
    order whatever the order became meanwhile, and an order that ended keeps its state and counts
    it. A dropped step that lands later counts on its order the same way. A live fill that ends
    otherwise records a skip with its intent's end: its failure reason on chain, `fill_failed`
    when never signed, `fill_lapsed` when its grant ran out in the queue.
  - A live fill dropped on its way holds its agent's line for 600 blocks from the drop, watched
    again after a restart, and its late landing counts with its own `filled` row in one write; a
    landing past the order's most fills still counts, with `notice.orderOverfilled`. A landed fill
    that cannot be valued counts after `settleAfterBlocks` with `notice.fillUnvalued`. After 2
    fills of an order failed on chain its next one waits 15 seconds, doubling to 5 minutes, and
    after 5 the order is cancelled with `notice.fillsFailing`. A fill the wallet queue refuses
    ends at once, cancelled, its row naming the cause; its terms hash, stored as it is confirmed,
    must hash again for the queue to sign it ([decision 0211](../DECISIONS.md#d0211)).
- **DCA order fills** ([decision 0246](../DECISIONS.md#d0246)) run the same path, one for each
  period that comes, with no trigger price: the schedule queue keeps the order's next period before
  the buy, a fill keeps it, and the order waits after a skip only once fills failed on chain, as an
  exit order does. A period more than 60 seconds late when the queue sees it is skipped with
  `missed`, and one past its minute when its buy reaches the head of the agent's line with
  `late`; a buy that cannot run behind a fill still settling is skipped with `fill_waiting`. A
  period a stop cut off between its keep and its buy is recorded as `missed` at the next start; an
  order whose period no longer reads records `period_unreadable` and is cancelled.
- **Copy order fills** ([decision 0260](../DECISIONS.md#d0260)) run the same path, one for each
  leader trade the order copies. The order reads its leader's trades in the order the leader
  watcher stored them, from the moment it became active, and keeps the last one it took in its
  trigger state before the trade's fill, so a trade is copied once per order, and once per
  transaction, side and token, only from a block at a confirmed depth behind the leader watcher; a stop between the
  two records a buy as `missed` at the next run, and leaves a sale to be sold again. A sale skipped
  for a passing reason (`engine_locked`, `fill_waiting`, `no_route`, `venue_down`, `fill_failed`,
  `fill_lapsed`) is sold again a minute later, for an hour from the leader's sale, then given up as
  `copy_sale_lapsed`; a buy is never tried again. A buy more
  than 60 seconds late is never made; a late sale is still made, at the price then, and told with
  `fill.copySellLate`. It copies a buy of a token other than the
  chain's coin and what it spends, at the least of its `perBuyUsdMicros`, the agent's
  `copy.perBuyUsd` and the leader's own buy, valued as the policy values it (`leader_unpriced` when
  nothing values it), and a sale of a token it bought, at the leader's share of what it holds from its own
  buys, never more than the wallet holds, rounded down. A buy whose dollars would pass its
  `dailyUsdMicros` over the last 24 hours, or the agent's `copy.perLeaderDayUsd` for the leader over its
  copy orders of that leader in any state, is
  skipped with `copy_daily_cap`; each buy that filled counts at the value the policy judged it at.
  A copy order waits after skips only once its fills failed on chain, as a DCA order does.
- **Auto mode** ([decision 0088](../DECISIONS.md#d0088)): an intent gets
  `authorizedBy: { approvalMode: "auto", modeVersion }` and skips `awaiting_confirmation` only when
  all of these hold at `simulated`: the agent's mode is `auto`; the engine is not locked, or the
  intent is a paper one ([decision 0103](../DECISIONS.md#d0103)); the kind is `swap`,
  `buy`, `sell`, or a `stake` that stakes within the caps or claims, inside the agent's own
  positions ([decision 0296](../DECISIONS.md#d0296)); it sells no token on
  the deny list ([decision 0101](../DECISIONS.md#d0101)); it buys no token with a risk warning
  ([decision 0363](../DECISIONS.md#d0363)): one the chain registry does not list, one the risk
  step measured a tax on, or one it passed with the verdict `warn`; it fits the per-trade and
  rolling-day caps; its fee per gas is at most the chain's network fee cap
  ([decision 0102](../DECISIONS.md#d0102)); any approval goes to a registry spender; the proposing
  turn carries no outside-content mark; and the proposer is the agent runtime, not an MCP client.
  Only the agent runtime the engine started, signed in with the token the engine made at that
  start, can say its turn read no outside content: its proposal takes the mark of its agent's
  running turn ([spec 8, section 4.3](runtime.md#section-4-3)). Any other proposal of the agent
  runtime carries the mark, so no client can clear it.
  Anything else opens a card. A receipt is sent when it settles. The test checks these conditions in
  this order and names the first that fails: `manual` (the agent is in manual mode), `locked` (the
  engine is locked and the intent is live), `send`, `kind`, `unstake` (an unstake), `deniedToken`
  (it sells a token on the deny list), `riskWarn` (it buys a token with a risk warning), `overCap`, `overFeeCap` (its fee per gas is above the network
  fee cap), `spender` (an approval to a spender outside the registry), `plugin` (a community plugin
  is on, [decision 0350](../DECISIONS.md#d0350)), `listedMcp` (a listed MCP server is on for the
  agent, [decision 0428](../DECISIONS.md#d0428)), `outside` or `mcp`. The card
  shows each code but `manual` with its `autoAsks` message (spec 4, section 3.4).
- **A token on the deny list** ([decision 0101](../DECISIONS.md#d0101)) may leave the wallet, by a
  sale, a swap or a send, but never enter it. The policy passes such an intent with the mark
  `sellsDeniedToken`, which the auto test reads, so it always opens a card.
- **The network fee cap** ([decision 0102](../DECISIONS.md#d0102)) is the most fee per gas a
  transaction pays without a tap: `chains.maxFeePerGasGwei` (spec 2), 1 gwei on BSC by default. The
  fee per gas is read when the steps are built. Above the cap, the intent is not refused: it opens a
  card, in either mode. No card shows a fee per gas yet, so no transaction is signed above the cap,
  tapped or not ([decision 0143](../DECISIONS.md#d0143)): the fee is read again when the queue takes
  the intent, at each later step and at each speed-up or cancel. Above the cap at the take, the
  intent stays `confirmed` and the queue tries again each block until the fee falls. A tapped
  intent whose confirmation runs out during that wait gets the next card version, for a new
  confirmation, and the owner gets `notice.feeAboveCap`; an auto intent expires (section 7, item
  5). A later step above the cap ends the intent as a step never signed (section 3). The card's
  fees line (spec 4, section 3) will show the fee per gas; until it does, a tap never raises the
  cap.
- **Rescue** ([decision 0044](../DECISIONS.md#d0044)): one intent, one card, one step per token per
  agent wallet, sent to the rescue address. It works while frozen and at every send level: a freeze
  does not cancel a pending rescue, since it pays only the owner's own rescue address
  ([decision 0099](../DECISIONS.md#d0099)). It moves the real funds in paper mode too: paper mode
  fakes trades, never the rescue. A rescue is stored live whatever the agent's mode, so it never
  fills on paper, and the wallet queue takes it while the agent is in paper mode
  ([decision 0100](../DECISIONS.md#d0100)). Its card expires after 10 minutes. A step that fails is
  retried up to 3 times, each time only after the failed transaction is final and a new simulation
  passes; the intent reconciles with every step's outcome.
  - **What moves:** each wallet on the rescue address's chain sends every token the chain registry
    lists and every asset it holds a live position in, with a balance above zero; no other token is
    looked for ([decision 0121](../DECISIONS.md#d0121)). Its native coin goes last, all of it above
    its agent's gas reserve, which stays to pay the rescue's own fees
    ([decision 0122](../DECISIONS.md#d0122)).
  - **One intent, many wallets:** the intent is stored under the oldest wallet that moves something
    and whose agent is active. Its quote lists every move with the wallet that signs it, and the
    card's terms hash covers them. The first wallet's queue takes the intent; each wallet then sends
    its own steps from its own queue, the wallets one after another. A step stuck at its nonce ends
    its wallet's part only ([decision 0123](../DECISIONS.md#d0123)). Each step, at its first run
    or after a restart, signs only while the address the card confirmed is still the rescue address
    in effect ([decision 0110](../DECISIONS.md#d0110)); once it changed, the rescue sends nothing
    more, reconciles with what landed, and the owner gets `notice.rescueStopped`.
  - **Checks:** each wallet's sends are simulated in order before the card opens. A send that
    fails, moves anything but its own amount out of its wallet, sets an allowance, or lands nothing
    at the rescue address is left out, and the rest go. With nothing left, no rescue is stored
    ([decision 0124](../DECISIONS.md#d0124)).
  - **One at a time:** while a rescue has not ended, `safety/rescue` answers its intent and plans
    nothing ([decision 0125](../DECISIONS.md#d0125)).
  - **Positions:** it reconciles once what each landed send took out of its wallet, the units and
    the gas, has left the positions at average cost, with no gain or loss
    ([decision 0127](../DECISIONS.md#d0127)).
- **Unfreeze** ([decision 0128](../DECISIONS.md#d0128)): one live intent of the owner's, which only
  `safety/unfreeze` stores, under the first agent it unfreezes and that agent's first wallet. Its
  quote names the agents to unfreeze and whether the install's freeze lifts too, so the card's
  terms hash binds them. It has no policy step, quote source, risk check or simulation of its own,
  and no step: it reaches its card at once, which never passes the auto test and lasts 10 minutes.
  On the tap, one write unfreezes what the card named and moves it to `reconciled`; the executor
  never takes it. A freeze cancels it like any unsigned intent.
- **Sends** ([decision 0091](../DECISIONS.md#d0091)). A send pays the rescue address or a saved
  address on the wallet's chain, under the send level; anything else ends `rejected_policy` with
  `send_level`, `outside_content_send` for a marked turn's address outside the book, or
  `unsaved_address`. A send by `.bnb` name resolves it at the resolve step and
  keeps the name and the address, which its card shows; the address must be saved as any other.
  When the wallet queue takes it, the engine reads the name again: an address that differs from
  the card's, or none, ends it `failed_check` with `name_moved` before anything is signed, and the
  owner gets `notice.nameMoved`. A send never runs in auto mode (`send`).
- **Approval revokes** ([decision 0309](../DECISIONS.md#d0309)). A `revokeApproval` sets one
  token's ERC-20 allowance of one spender to zero. The spender must be a contract the chain registry
  lists on the wallet's chain and the wallet's ceiling names; any other ends `failed_check` with
  `spender_unlisted` before any card. Its plan is the token's `approve(spender, 0)`: the simulation
  must move nothing out of the wallet and set only that allowance, at zero, and the signer allows
  that spender alone, at zero. It counts against neither cap, never runs in auto mode (`kind`),
  and ends `rejected_policy` with `paper_only` in paper mode. It passes a freeze, still with its
  card, though a freeze cancels one that waits when the freeze lands
  ([decision 0312](../DECISIONS.md#d0312)). Its network fee leaves the coin's position as a
  departure ([decision 0127](../DECISIONS.md#d0127)).
- **Staking** ([decision 0296](../DECISIONS.md#d0296)). A `stake` intent stakes, unstakes or
  claims through its venue. The checks:
  - **Caps.** A stake counts its USD value, its BNB at the price
    [decision 0059](../DECISIONS.md#d0059) gives, against the per-trade cap and the rolling 24-hour
    cap, and is refused over either as a trade is; it never spends the gas reserve. An unstake and
    a claim store no value, so neither cap counts them: an intent worth nothing passes both caps,
    even on a day whose spending already passed them ([decision 0327](../DECISIONS.md#d0327)). The
    venue's own cap on its call ([decision 0325](../DECISIONS.md#d0325)) stands for the ceiling's
    cap per transaction in the policy; a stake above what the wallet's stored ceiling lets one
    stake carry, as a ceiling written before that decision does, ends `failed_check` with
    `stake_over_ceiling` before any card.
  - **Plan.** The venue plans the move before the card, with the chosen validator's yearly rate
    read from that validator alone, and the intent stores the plan as its quote, so the card's
    terms hash binds both. The venue host holds the plan to the request (`other_plan`, and
    `short_unstake` for an unstake that takes out less than its amount), its receipt units to the
    validator's receipt token (`other_receipt`), a claim's parts to the wallet's own parts ready by
    then (`unready_part`, paper and live), and the built call to the plan, each a
    `decode_mismatch`. A rate above 10,000% a year is not shown. An unstake without an amount
    unstakes the whole stake; a claim takes none. A refusal keeps the facts its words name (the
    validator, the venue's least, when the next part is ready) for every surface. When the wallet
    queue takes the move, the venue plans it again before any signature: a refusal ends it
    `failed_check` with the venue's reason, a plan of another move than the card's with
    `decode_mismatch`, and an unstake of more receipt units than the wallet holds now
    `exceeds_staked`.
  - **Simulation.** The simulation holds what leaves the wallet: at most the plan's value of the
    chain's coin, the plan's receipt units and the venue's voting token, which an unstake burns,
    and nothing else; no approval is set.
  - **Reconciliation.** A landed move is booked from what its venue reads back of its
    transaction, never from its plan: a stake's receipt units, an unstake's coin and request, a
    claim's parts ([spec 3, section 2.3](database.md#section-2-3)). The venue host holds the
    read-back to the plan the card confirmed (`other_move`, `other_coin`, `other_shares`,
    `other_request`, `other_parts`), and a read-back that fails is logged and never booked. Each
    move is booked once, across a stop: an unstake's unbonding is written before its sale, a stake
    whose dropped step landed after all is booked as it lands, and a paper move a stop cut off is
    booked at the next start.
  - **Own wallet only.** The quote step's decode holds every argument that names who is paid or
    credited (a delegator, a beneficiary, a recipient) to the agent's own wallet; the ceiling binds
    the same arguments.
  - **Venue checks.** A stake below the venue's least ends `failed_check` with
    `below_min_stake`, one to a jailed validator `rejected_policy` with `validator_jailed`, and the
    venue's other refusals `failed_check` with their check reasons above, each before any card.
  - **Auto mode.** A stake within the caps and a claim may pass the auto test; an unstake never
    does (`unstake`): it locks the funds for the unbonding time.
  - **Unbonding.** An unstake's card and receipt say when its funds can be claimed: the card the
    later of the venue's time at the quote and the card's expiry plus the unbonding time, the
    receipt (`receipt.unstaked`) the time of the venue's own request, which reconciliation stores
    ([spec 3, section 2.3](database.md#section-2-3)). The owner gets `notice.claimReady` once
    they can be claimed, once per unstake, from a check each minute.
  - **Paper mode.** A paper stake moves paper BNB into a paper staking position at the venue's
    quote; a paper unstake waits the venue's unbonding time before a paper claim can take it back.
    A paper position counts the venue's receipt units, and a paper unstake keeps its coin in an
    unbonding row of its own until a paper claim takes it.
- **Bridges** ([decisions 0067](../DECISIONS.md#d0067) and [0297](../DECISIONS.md#d0297)). A bridge
  is a cross-chain send: it pays an address book entry on its destination chain, or the rescue
  address on an EVM destination chain while that address holds no code on either chain, under
  the send level. It counts its USD value against both caps, never runs in auto mode, and ends
  `rejected_policy` with `paper_only` in paper mode.
  - **Its wallet and route** ([decision 0319](../DECISIONS.md#d0319)). Its routes are those a
    bridge the engine runs serves for the token it sends to the destination chain, at the venues
    the agent's limits allow (else `venue_off`). With no wallet named it runs from the default
    wallet on a main wallet's route, else from the agent's bridge wallet on a bridge venue's route,
    else `intent.bridge_wallet_missing`; a named bridge wallet takes only bridge venues' routes, and
    any wallet named where no route it may take serves is `intent.bridge_wallet_only`, each before
    anything is stored. After the policy, the payee's checks run (section 4), then every route is
    quoted, each venue within 3 seconds; a least output below the amount less the agent's slippage
    limit is not taken, and the best least output wins.
  - **The rescue address** is the payee only after its code is read again on the wallet's chain and
    on the destination, after the policy and before the quote, so before each card, and again when
    the wallet queue takes the bridge: any code on either chain, a delegation included, ends it
    `rescue_not_plain` before its card, and keeps a confirmed one unsigned
    ([decision 0318](../DECISIONS.md#d0318)). An entry is read again the same way.
  - **At the queue** the policy runs again on the card's amount and payee, and a bridge whose
    quote expired by the engine's clock, or whose rescue address changed or gained code, stays
    unsigned until its confirmation runs out ([decision 0319](../DECISIONS.md#d0319)).
  - **One deposit.** Its plan is an exact approval when the token needs one, then one deposit. The
    quote step decodes the deposit: its recipient bytes, through the address codec of the
    recipient's chain family, equal the entry's; its destination chain is the entry's; its
    depositor is the wallet; its message is empty. A deposit is never signed again once a
    transaction used its nonce.
  - **Delivery.** `finalized` means the deposit is final and the bridge is in transit. From there,
    the destination chain family's reader reads the transaction the venue's status names for the
    fill, at that chain's final commitment, and finds the payment to the recipient in the
    delivered token, at least the quote's minimum: an `eip155` chain's receipt and its transfer
    logs (or the native value) to the recipient, Solana's transaction at `finalized` commitment
    and the recipient's change of the delivered mint
    ([decision 0298](../DECISIONS.md#d0298)). Only that read moves the intent to `reconciled`, its
    delivery `delivered`. A status that says filled while the read finds nothing changes nothing.
  - **Refund.** A refund the venue pays back to the wallet, read on the source chain the same way,
    moves the intent to `reconciled` with its delivery `refunded`, and the units come back as an
    arrival.
  - **Late.** Two hours after the deposit is final, an undelivered bridge's delivery is marked
    `late` once, and the owner gets `notice.bridgeLate`. No timer ends it: it waits in
    `finalized` until a delivery or a refund is read, and the daily summary counts it.
- **Webhook rule cards** ([decision 0299](../DECISIONS.md#d0299)): `webhookRule/create` stores a
  `webhookRule` intent in the agent's mode, as `order/create` stores an `autoOrder` one: its quote
  is the rule's bounds, it passes policy, quote, risk and simulation with nothing to check, never
  passes the auto test (`kind`), and opens one card. On the Confirm the rule becomes `active` in one
  write that checks the confirmation; a card that ends otherwise ends the rule. Each accepted alert
  of an active rule is a fill with
  `authorizedBy: { webhookRule, event, alertId?, fillsBefore, termsHash? }`, keyed on the alert's
  `webhook_events` row, which one fill at most counts ([decision 0338](../DECISIONS.md#d0338)),
  run as an auto order's fill, sized from the rule's bounds alone, in its agent's one line of fills,
  and counted on its rule in the paper fill's own write. A fill that cannot start within a minute
  of its alert's arrival, or stamped later than now, is skipped as `late`, one the engine was
  locked for as it arrived as `engine_locked`, an alert its rule's old URL took, by its row, as
  `url_rotated`
  ([decisions 0336](../DECISIONS.md#d0336) and [0337](../DECISIONS.md#d0337)). A live rule's fill
  runs only while live fills are on, else it ends `failed_check` with `live_fills_off`
  ([decision 0342](../DECISIONS.md#d0342)). It signs under a fill grant whose source is the rule,
  its terms hash a `ruleFill` document stored as it is confirmed, and holds its agent's line until
  its alert ends: an alert behind a settling live fill, or while a rule whose fills failed on chain
  twice since its last fill backs off, is skipped as `fill_waiting`, the failures counted from the
  rule's fills alone. The move that ends the fill writes its alert, and nothing else ends an alert
  whose live fill is confirmed: `filled` and counted on its rule as it reconciles, or after the
  settle wait at its quote when its trade cannot be valued; a skip with the lapse, the failure, the
  queue's refusal, `frozen` or `owner_cancelled`, the last ending the rule with
  `notice.webhookRuleCancelled`, and the fifth failure since its last fill ending it with
  `notice.webhookRuleFailing`; a late landing turns its `stuck_dropped` skip into the fill.
- **Identity registration** ([decisions 0071](../DECISIONS.md#d0071) and
  [0335](../DECISIONS.md#d0335)) is a single step to the ERC-8004 registry, from the agent's main
  wallet, which only the owner proposes: the agent runtime's and an MCP client's are
  `intent.owner_only`, storing nothing. An agent whose identity binference holds, or whose wallet
  the registry reads holding one, is `intent.identity_exists`, storing nothing. Its quote is its
  registration file with every field the card shows; it moves no funds, so it stores no value and
  counts against neither cap, and never passes the auto test. It reconciles once the registry
  reads back the id its `Registered` event gave, held by the wallet with the card's file, and that
  identity is stored with the move; one read back otherwise reconciles with none stored, and the
  owner gets `notice.identityMismatch`.
- **Token launch** ([decision 0082](../DECISIONS.md#d0082)): the image and metadata are uploaded and
  pinned through the launchpad's own API first; the intent waits in `quoted` until the launchpad
  reports the pin (a gateway read before that can break the image for good). Then the create
  transaction, and the first buy when asked, run as steps of one intent. A launchpad with no API
  for them, such as Genius.fun, uploads nothing: its create call carries the words and a picture
  link the owner hosts, nothing reads the picture or the link, and the launch passes `quoted` at
  once, with no pin to wait for ([decision 0276](../DECISIONS.md#d0276)).
  - **In paper mode it is refused** (decided by the owner on 2026-10-10): the policy ends it
    `rejected_policy` with `paper_only` before any upload, pin, quote or signature. A launch
    publishes the token's name and picture for good, and a paper token would have no address to
    trade. Its venue options are checked by the launchpad's plugin when it is proposed, so the
    refusal shows every setting as checked (spec 4, section 3.6).
  - A launch never passes the auto test (`kind`), in either mode.
  - A live launch is quoted by its launchpad from its contracts (the launch fee, the first buy's
    output) before the policy judges the first buy and the fee; it runs from the agent's live
    launch wallet alone, else `needs_launch_wallet`; the engine reads its picture once, and the
    launchpad uploads it and asks for the pin. In `quoted` the engine asks the launchpad for the pin
    at once and every 3 seconds, for at most 5 minutes after the upload. Only `pin_reported` moves
    it on, to `assessed`: it has no token to weigh. Its simulation, card and execution follow
    [decision 0234](../DECISIONS.md#d0234); `intent/propose` answers it once it waits for its pin.
- **Buy and sell: the place.** `buy` and `sell` name a token, never a venue. At
  `checked → quoted`, the engine asks each launchpad plugin among the agent's venues whether the
  token is on its curve now, from the launchpad's own contract at the latest block.
  - A launchpad that holds the token on its curve takes the trade: the quote and steps come from
    its curve, and no aggregator is asked, since none can trade a curve token.
  - When none holds it, because it never launched there or it graduated, the trade goes to the
    pools through the aggregators, and the best quote wins, as for a `swap`. A Brew token counts as
    Brew's only when Brew's registry records its launch, and trades in the pools either way.
  - A token on the curve of a launchpad the agent's venues leave out ends `rejected_policy` with
    `venue_off`. Two launchpads that both claim one token end it `failed_check` with `no_route`,
    and the log names both.
  - A curve trade spends and receives what the launchpad's contract takes, its quote token or the
    chain's coin as its plugin declares; any other `spend` or `receive` ends `failed_check` with
    `no_route`.
  - The place is part of the quote, so the terms hash covers it. A re-quote at the tap that finds
    another place, because the token graduated meanwhile, opens the next card version, which warns
    of it. An auto order's fill picks its place the same way at each fill.
  - A sale by `percentBps` reads what the wallet holds of the token when the quote is built, on
    chain for a live wallet and from the paper position for a paper one, and sells that share,
    rounded down.
- **Exit orders on one position** (decided by the owner on 2026-10-10). An exit order (spec 1,
  section 8.2) belongs to its position: its wallet, its token and its mode.
  - The fills of one position's exit orders run one at a time: a trigger whose position has another
    exit fill that has not settled waits for it, then is judged again on what the position holds.
  - When an exit order's fill settles (`reconciled` or `paper_filled`) and the position holds none
    of the token, every other active exit order on it moves to `ended` with the end reason
    `position_closed`, in the transaction that records the fill. The owner gets one
    `notice.ordersEnded` for them. One that became active after the fill read them ends right after
    the fill, with a `notice.ordersEnded` of its own ([decision 0197](../DECISIONS.md#d0197)).
  - A fill that leaves part of the position ends nothing. The other exit orders stay active, and a
    share-sized one sells its share of what is left.
  - An exit order whose trigger fires on a position that holds none of the token, because a sale
    outside the exit orders emptied it after the order was made, ends the same way, with
    `position_closed`, instead of being skipped at each new price; the owner gets
    `notice.exitEnded`. A position never held while the order lived is not emptied: the order
    skips as `nothing_to_sell` and stays active ([decision 0197](../DECISIONS.md#d0197)).
- **Auto order cards** ([decision 0189](../DECISIONS.md#d0189)): `order/create` stores an
  `autoOrder` intent in the agent's mode, with the proposal's outside-content mark. Its quote is the
  order's terms; it passes policy, quote, risk and simulation with nothing to check, never passes
  the auto test (`kind`), and opens one card. On the Confirm, the order becomes `active` in one
  write that checks the confirmation, then the intent moves to `reconciled`; a paper `autoOrder`
  never reaches the paper fill, and none reaches a queue. A card that ends otherwise ends its order.
- **Buy order sizes** ([decision 0190](../DECISIONS.md#d0190)): a buy order's fill spends the asset
  its order names (spec 1, section 8.2). A fill sized `{ percentBps }` reads the wallet's balance
  of that asset when its quote is built, on chain for a live wallet and from the paper portfolio
  for a paper one, takes the spendable part (all of a token; of the chain's coin, what lies above
  the gas reserve) and spends that share of it, rounded down. A fill sized `{ base }` spends that
  amount, and one sized `{ usdMicros }` that value priced at the fill. Each fill is a `buy` intent
  that runs policy and risk again, so the per-trade cap, the rolling 24-hour cap and the gas
  reserve hold for it as for any trade.
- **CEX orders** are not in v1 ([decision 0456](../DECISIONS.md#d0456)): the engine refuses a
  `cexOrder` request with `intent.kind_unavailable` before it stores anything.

<a id="section-6"></a>

## 6. Transaction records

Each step has a transaction record with its own state:

| State        | Meaning                                                     |
| ------------ | ----------------------------------------------------------- |
| `built`      | Unsigned and decoded                                        |
| `signed`     | Signed; the raw bytes are stored before any send            |
| `sent`       | Accepted by at least one relay                              |
| `included`   | In a block                                                  |
| `final`      | Past finality                                               |
| `reverted`   | Included with status 0                                      |
| `dropped`    | Gone from every relay, and its nonce is still free          |
| `superseded` | Another transaction took its nonce (a speed-up or a cancel) |

Stuck steps ([ARCHITECTURE.md section 7](../ARCHITECTURE.md#section-7)):

1. Not included after 20 blocks: simulate again. Still valid: send the same bytes again.
2. Still valid but not included after 40 blocks: a speed-up, the same transaction with a gas price
   at least 10% higher, signed again at the same nonce. The old record becomes `superseded`.
3. No longer valid: a cancel, a 0-value transfer to the wallet itself at the same nonce with a gas
   price at least 10% higher. The intent ends `failed_onchain` with reason `stuck_cancelled`.
4. Every relay turned the step's bytes away for 60 blocks, each with an answer that says it holds
   none of them, no transaction the step replaced may still sit with a relay, its nonce is still
   free, also by the count a node takes with its pool (`pending`), and no node knows any of the
   step's transactions: the step is recorded `dropped`, which frees its nonce, and the intent ends
   `failed_onchain` with reason `stuck_dropped` ([decision 0115](../DECISIONS.md#d0115)). A step
   no rule can move waits 60 blocks for this, getting the same bytes every 20, before it is handed
   over still `executing`. A step handed over keeps its nonce, so it holds its wallet's queue: it
   gets the same bytes every 20 blocks until a block holds one of its transactions or the drop
   rule drops it, no later step of the wallet signs behind it, and the owner gets
   `notice.walletHeld`. The executor watches a dropped step's transactions for 600 more blocks,
   off the wallet's queue. One that lands after all raises `notice.droppedLanded` and is booked as
   a late landing, a record of its own linked to the intent, which stays `failed_onchain`: the
   rolling cap counts the intent again (section 9), and once every step of the plan is in a final
   block the trade goes into the positions and realized P&L ([decision 0147](../DECISIONS.md#d0147)).

"Simulate again" means preparing the step's draft again on the latest state, whose gas estimate
runs the call there. No speed-up or cancel is signed with a fee per gas above the network fee cap
([decision 0143](../DECISIONS.md#d0143)); the step is handed over instead
([decision 0115](../DECISIONS.md#d0115)). Whichever transaction at a step's nonce lands is the
step's; the store supersedes the others in the same write. A nonce that seems used by another
transaction counts as another's only once a final block holds it and the step's receipts, read
again then, show none of its own, as at recovery (section 7).

A signature for a speed-up or a cancel is a new signature for the same confirmed intent; the signer
checks it against the same confirmation record, and signs a cancel for one minute after that
record expired ([decision 0116](../DECISIONS.md#d0116)). The executor reads the authorization
again right before each later step, speed-up and cancel: an auto grant carries the agent's approval
mode as it stands then, so a switch to manual stops every later signature of the intent, and no
later step or speed-up is signed once the confirmation expired. A later step that nothing
authorizes any more ends the intent as a step never signed; a stuck step waits for the drop rule.

<a id="section-7"></a>

## 7. After a crash

On startup ([ARCHITECTURE.md section 24](../ARCHITECTURE.md#section-24)), before any order resumes:

1. Every step in `signed` is looked up by hash. Found: it continues from what the chain shows. Not
   found and its nonce is free: it is sent again with the same bytes.
2. Not found and its nonce is used by another transaction: the intent moves to `unknown_after_send`,
   and reconciliation reads that nonce's transaction. It is ours (same hash after all): continue. It
   is not ours: the intent ends `failed_onchain` with reason `nonce_taken` and an alarm notice.
3. Nothing is ever signed again for a step until its earlier transaction's fate is known.
4. Recovery never signs, except a rescue's unsent steps and a live order fill's later steps: a
   fill whose first step landed goes on under its fill grant while it holds, and resets the
   approval it left to 0 once it does not ([decision 0211](../DECISIONS.md#d0211)). A step with no stored transaction ends the
   intent: `cancelled` when no step was signed, `failed_onchain` with `step_unsent` once an earlier
   step landed, each with an owner notice ([decision 0109](../DECISIONS.md#d0109)). The executor
   ends an intent the same way when a step cannot be signed or stored, custody or the signer fails
   as it signs (`eth_signTransaction` sends nothing), or no node answers as the step is prepared. A signer service's `over_sums` stores
   `day_sums`, and its `locked` stores `signer_locked`, in the place of `step_unsent`
   ([decision 0427](../DECISIONS.md#d0427)). A lost lease, `store.lease_lost` or
   `store.lease_mismatch` from a store write or the signer service, ends nothing: the run stops
   where it stands, and the install's next holder recovers the intent from what is stored
   ([decision 0436](../DECISIONS.md#d0436)). A rescue left `executing`
   goes on instead: a step a block holds is done, a signed or sent step goes on with its stored
   bytes, and a step with no stored transaction is signed as at its first run while the owner's
   confirmation lasts. Once it has run out, that step fails and the rescue reconciles with what
   landed ([decision 0126](../DECISIONS.md#d0126)). A step whose transactions were dropped ends
   `failed_onchain` with `stuck_dropped`, unless a block holds one of them after all
   ([decision 0115](../DECISIONS.md#d0115)).
5. A `confirmed` live intent whose confirmation, auto grant or fill grant ran out while the engine
   was stopped or locked moves to `expired`, with `notice.confirmationLapsed`; nothing is signed. One that
   still holds waits for the queue until the engine holds its keys
   ([decision 0120](../DECISIONS.md#d0120)). A running engine does the same for an intent its
   queue refused or left `confirmed` ([decision 0146](../DECISIONS.md#d0146)): one whose authorization ran out while it waited behind the
   wallet's other intents, one whose first step no node could prepare, which the queue tries
   again each block until then, and an auto intent whose fee per gas stayed above the cap. A
   tapped intent that waited for the fee gets a new card version instead
   ([decision 0143](../DECISIONS.md#d0143)).
6. A live order fill a stop left before its confirmation is cancelled unsigned, and its order
   records `fill_failed`; a confirmed one is the executor's, as any live intent
   ([decision 0210](../DECISIONS.md#d0210)).
7. Every other intent a stop left in `proposed`, `checked`, `quoted`, `assessed` or `simulated`,
   live or paper, moves to `cancelled` on `cancel_requested` with the cause `engine_stopping`,
   before the queue takes any `confirmed` intent and before any order runs: nothing of it was
   signed and no card of it was shown, so the owner gets no notice, and the proposer reads the end
   in the intent list. An auto order's or a webhook rule's card ends its order or rule with it, as
   a denied or expired card does. A fill is left to its own repair (item 6, and
   [decision 0338](../DECISIONS.md#d0338) for a webhook rule's), and a token launch past
   `proposed` to its pin check ([decision 0237](../DECISIONS.md#d0237)). A running engine never
   does this; on bInference Cloud the worker that takes the install's lease does it at its start
   ([decision 0444](../DECISIONS.md#d0444)).
8. Every auto order active at the start is re-checked once, on the first price of its token read
   after the start, and the owner gets one `notice.resumed` when an order was checked; a sleep of
   the machine found while the engine runs is re-checked the same way. No fill runs on a price
   read before the latest resume (decisions [0266](../DECISIONS.md#d0266) to [0268](../DECISIONS.md#d0268)).

<a id="section-8"></a>

## 8. Ledger, pushes and notices

| Transition into                                   | Ledger entry | Push             | Owner notice ([ARCHITECTURE.md section 27](../ARCHITECTURE.md#section-27)) |
| ------------------------------------------------- | ------------ | ---------------- | -------------------------------------------------------------------------- |
| `proposed`                                        | ✓            | `intent/created` |                                                                            |
| `awaiting_confirmation`                           | ✓            | `card/opened`    | The card itself                                                            |
| `confirmed`, `denied`, `expired`, `cancelled`     | ✓            | `card/closed`    | The card becomes a receipt                                                 |
| `rejected_policy`, `risk_blocked`, `failed_check` | ✓            | `intent/changed` | Only for auto order and webhook fills (skipped fill)                       |
| `executing`, each step `sent`                     | ✓            | `intent/changed` |                                                                            |
| `reconciled`, `paper_filled`                      | ✓            | `intent/changed` | Every fill                                                                 |
| `failed_onchain`, `unknown_after_send`            | ✓            | `intent/changed` | Always                                                                     |

A bridge's `finalized` move pushes `intent/changed` and edits its receipt to `receipt.bridgeSent`;
its delivery's `late` mark pushes `intent/changed` with `notice.bridgeLate`, and its `reconciled`
move tells a late bridge's arrival with `notice.bridgeArrived` and a refund with
`notice.bridgeRefunded` ([decision 0297](../DECISIONS.md#d0297)). A move to `cancelled` on a step
never signed has no card to close; the owner gets `notice.notSigned` instead
([decision 0109](../DECISIONS.md#d0109)). A token launch gets words of its own: `notice.launchNotSigned` in
place of `notice.notSigned`, and `notice.launchStepUnsent`, which names the exact approval that
still stands, in place of `notice.stepUnsent` ([decision 0289](../DECISIONS.md#d0289)), and the fee
a lock of the token's address paid once it landed ([decision 0480](../DECISIONS.md#d0480)). A launch
whose create call reverted, was cancelled or dropped once a step before it landed gets
`notice.launchFailedPartWay`, in place of `notice.stepDroppedPartWay` for a dropped one, and a landed
lock's fee and its network fee leave the coin's position as a departure at that end, named on the
move for the receipt ([decision 0480](../DECISIONS.md#d0480)). A move from
`confirmed` to `expired` at recovery has none either; the owner gets `notice.confirmationLapsed`
([decision 0120](../DECISIONS.md#d0120)). A dropped step's notice is `notice.stepDropped`, or
`notice.stepDroppedPartWay` once an earlier step landed ([decision 0115](../DECISIONS.md#d0115)).

Every other transition pushes `intent/changed` without a ledger entry. The ledger entry records the
state, who or what caused it (surface, device or token), and the hashes involved; a paper intent's
entries also carry `paper: true` ([decision 0157](../DECISIONS.md#d0157)).

<a id="section-9"></a>

## 9. Concurrency

- One intent is moved by one worker at a time: the intent's queue (`intent:<id>`).
- Signing and sending go through the wallet queue (`wallet:<account>`, width 1), which owns the
  nonce ([rule 6](../ARCHITECTURE.md#rule-6)).
- Every state write carries the version read before it (`version` column); a stale write fails and
  the worker reloads.
- A card's timer and a tap race safely: the first committed write wins, and the loser sees a
  terminal state.
- One agent's confirmations, by a tap or the auto mode, run one at a time against its rolling cap:
  each reads the confirmations every earlier one left, so two that pass the cap together never both
  land, and a tap that would pass it fails `limit.daily_cap` with its card left open
  ([decision 0136](../DECISIONS.md#d0136)). A confirmed intent that ended `failed_check` signed
  nothing, so it does not count either ([decision 0311](../DECISIONS.md#d0311)). An intent that ended
  `failed_onchain` counts again
  once a late landing is linked to it ([decision 0147](../DECISIONS.md#d0147)).

<a id="section-10"></a>

## 10. Invariants

Property tests (fast-check) hold these for every generated history:

1. No transition leaves a terminal state.
2. Every signed transaction has a confirmation record (or an `authorizedBy` that was valid at
   signing) whose intent hash matches its step.
3. A paper intent never reaches `executing`, and a rescue is never a paper intent
   ([decision 0100](../DECISIONS.md#d0100)).
4. The amount sent never exceeds the amount on the confirmed card version.
5. A recipient is always the agent's own wallet, except a send, bridge or rescue to its confirmed
   target.
6. Two steps never hold the same nonce in `signed` or `sent` for one wallet, except a step and its
   `superseded` predecessor.
7. Every terminal state has exactly one ledger entry, and the ledger's hash chain verifies.
8. An auto-authorized intent is never a send, withdrawal, unstake, bridge, launch or new-spender
   approval, never exceeds a cap, never sells a token on the deny list, never buys a token with a
   risk warning ([decision 0363](../DECISIONS.md#d0363)), never pays a fee per gas above the
   network fee cap, and never comes from an outside-content turn or an MCP client. A fill
   is held to the same, but for the outside-content mark its order's confirmed card carried: it is a
   buy or a sell of its order's token in its order's wallet and mode, inside its order's bounds, and
   is confirmed only on a fill check that names no breach ([decision 0195](../DECISIONS.md#d0195)).
9. A send's target is always the rescue address or a saved address
   ([decision 0091](../DECISIONS.md#d0091)).
10. No 24-hour window holds confirmations of one agent in one mode whose values together pass its
    rolling cap ([decision 0136](../DECISIONS.md#d0136)).
11. No exit order fills after another exit order's fill emptied its position, and two exit fills of
    one position never run at once.
12. A sale by `percentBps` never sells more than the wallet held when its quote was built.
13. A paper launch never uploads, pins or signs anything.
14. No auto order is `active` without a confirmation of its `autoOrder` intent's card, and a frozen
    agent has no `active` order ([decision 0189](../DECISIONS.md#d0189)).
15. A buy order's fill by `percentBps` never spends more than the wallet's spendable balance of
    what it spends when its quote was built, and never the gas reserve
    ([decision 0190](../DECISIONS.md#d0190)).
16. A live fill signs only while its order holds the fills it had when the fill was proposed, and
    each live fill that lands counts on its order once, so an order never fills past its fills
    ([decision 0210](../DECISIONS.md#d0210)).
17. A token launch never reaches `assessed`, its card, `confirmed` or `executing` before its
    launchpad reports the pin ([decision 0234](../DECISIONS.md#d0234)).
18. No stake passes the per-trade or the rolling 24-hour cap, and no unstake or claim counts against
    either ([decision 0296](../DECISIONS.md#d0296)).
19. A staking move pays or credits no account but the agent's own wallet, and a bridge pays no
    recipient but the rescue address or an address book entry of its destination chain
    ([decision 0297](../DECISIONS.md#d0297)).
20. A bridge reaches `reconciled` only after a read of its destination chain found the payment to
    its recipient, or a read of its source chain found the refund; a send by name signs only to the
    address its card showed.
