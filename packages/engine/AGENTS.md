# @binference/engine

Domain and use cases: intents, policy, risk, confirmations, wallet queues, orders, watchers,
ledger and paper mode.

The root [AGENTS.md](../../AGENTS.md) and [core's schema pattern](../core/AGENTS.md) apply here.
Rules for this package:

- It is pure money code: no I/O, no `Number` on an amount, time only through the `Clock` port and
  randomness only through the `Random` port. Use cases take their ports through a factory.
- Its public API is what `src/index.ts` exports; every export carries TSDoc.
- It meets the money bar: 95% lines and branches, and Stryker mutates it.
- `src/intents/state-machine.ts` is the one owner of intent states. No other module decides or
  writes a state. A new transition adds a row and its guard to `transition-table.ts`, a line to
  the table test and a property case, and follows a change to
  [spec 6](../../docs/specs/intent-states.md).
- Guards are pure: they read only their input. A step that owns a check (policy, venue, risk,
  simulation, wallet queue) reports its outcome as a trigger; the state machine decides.
- A reason code an intent stores is in a closed list in `intent-reason.ts`, and every code has an
  English and Chinese message `reason.<code>`.
- The policy step (`src/policy/`) decides and never writes. It reads prices only through the
  `PriceSource` port, rounds every USD value up, and names every rule an intent breaks in spec 6's
  order. A new rule takes its reason from that list and adds a property case. It compares assets
  in their family's canonical form (`canonicalAsset` of `@binference/chain`): a request's assets
  and the token lists take it where they enter, and the facts read a stored list in it.
- A card is data: each line a key of `cardKeys` with typed values, never English text. Every key
  has an English and Chinese message, and each surface renders the lines as `cardLineText` of
  `@binference/i18n` writes them in plain text, escaping them for its own markup; Telegram draws
  them from `cardLinePieces`, the same text with its values apart (decision 0473). A closed card's
  receipt in Telegram carries the `summary` of what it confirmed, its header as `card.header.done`
  writes it and its action line, drawn from the stored intent (`src/surfaces/card-summary.ts`)
  only through `CardShowings.summary`, which the relay and a press ask for; `settled` draws none,
  so the intent views pay nothing for it. A card it can no longer draw gives none.
- The confirmation step (`src/confirmations/`) picks the trigger an answer or the card timer is,
  and writes only through the `ConfirmationStore`, under the row version it read; the state machine
  decides each move.
- The venue host (`src/venues/`) is the only caller of venue code. It sets every trade's terms,
  copies what a venue returns, and refuses what it cannot read: a throw or a timeout is
  `venue_down`, a failed check `decode_mismatch` with the check named. A new check is a
  `BuildMismatch` code, a case in `build-checks.test.ts` and a property case. A venue's price
  read reaches the watchers only through the host's copy, whose pricing step can neither throw nor
  answer a price at or below zero (decision 0192). A launchpad whose sign-in template the registry
  holds gets, for its upload's call alone, the sign-in the money path bound to that launch
  (`money-path/launch-sign-in.ts`, decision 0477): it reads the launch again before each signature
  and signs through custody's `signLaunchpadSignIn`; the host's gate refuses a message the template
  does not fit, closes once the upload's call ends however it ends, and keeps each refusal or
  fault by its kind, which ends the launch `sign_in_refused`, `sign_in_unfit`,
  `sign_in_unsupported` or `sign_in_failed` before its card.
- The watchers' judgments are pure and live in `src/market/`: `watcher-lag.ts` turns a lag in
  blocks into the `watcher` signal and `notice.watcherLag`, and `price-cross-check.ts` compares the
  watchers' prices with the data sources' on their schedules (decision 0193). They decide nothing
  about a fill.
- Ports live in `src/ports.ts`, and custody's ceiling editor and wallet maker in
  `src/install/ports.ts`; their contract suites and fakes ship from `src/testing.ts`
  (`@binference/engine/testing`), which only tests import.
- The store ports in `src/ports.ts` (`IntentStore`, `LedgerStore`, `IdempotencyStore`,
  `InboxStore`, `AccessStore`, `AgentStore`, `InstallStore`, `ConfigJournal`, `NoticeStore`), and
  the owner's bot's `OwnerStore` and `CardCopyStore` in `src/surfaces/ports.ts`, and `OrderStore`
  in `src/orders/ports.ts`, are implemented in `@binference/store`, which imports this package. Each record they pass has a
  declared type and a zod schema, since it crosses the store worker boundary. A change to a store
  port changes its contract suite, its fake and its SQLite adapter together.
- `BotUpdateSource`, `ModelBilling`, `MarketData` and `PriceSource` (a port of `@binference/chain`,
  which the chain families implement) are profile parts (ARCHITECTURE.md section 30): each TSDoc
  names its adapters, and each fake in
  `@binference/engine/testing` is shaped like the hosted adapter (a webhook relay, prepaid credit, a
  shared market-data service). Nothing here names or reads a profile; `guards/no-profile-mention`
  fails code that does.
- The in-memory fakes check every rule a write must pass before they change anything, as the
  SQLite store's transaction does, and they fail with the same `store.*` codes.
- Positions (`src/positions/`) follow average cost (decision 0058) in bigint base units and
  micro-dollars, and move each dollar once: what a sale takes out of one position is the cost of
  the next. Values at the time round up, values now round down, the cost a sale takes rounds up and
  the last unit takes all that is left. A change to a rounding rule changes its unit test and its
  case in `*.property.test.ts`.
- Funds that arrive without a trade (a deposit, the paper starting balance) are an arrival: priced
  through `PriceSource` when they arrive, they open a position at that value. With no usable price
  the arrival is stored without a value and opens no position, and a sale of units no position
  holds counts no gain or loss.
- Funds a send takes out of a live wallet are a departure (decision 0127): the units sent and the
  gas leave their positions at average cost, the cost rounding down, with nothing realized. An
  intent's departures are stored once, with their position writes.
- The portfolio (`portfolio/get`, `portfolio/pnl` and the daily summary's totals, decision 0329)
  reads each wallet through `readHoldings` (`src/operations/read-holdings.ts`): a staking venue's
  receipt token is worth the coin's price times its pool (`stakePricesOf`), asked once per read and
  never by the policy or the money path; an unbonding no claim took counts at its coin's price now,
  a bridge in transit at the value its units left with, live and paper apart, each once. These are
  displays and fail soft: a staking venue that does not answer leaves its tokens with no value,
  out of the totals, as any unpriced token. A change to what a total counts changes
  `portfolio-view.property.test.ts`.
- `PositionStore` has its fake and contract suite; its SQLite adapter is
  `createSqlitePositionStore` in `@binference/store`.
- The ledger chain check (`src/ledger/`) reads entries and never writes.
- The stored intents (`src/intents/create-stored-intents.ts`) are the engine's one writer of
  intents: every new intent and every move goes through them, so each write lands as the state
  machine decided it and pushes its events. The confirmations write through them as their
  `ConfirmationStore`; nothing else calls `IntentStore.create` or `transition`.
- Auto orders (`src/orders/`, decision 0189): `order-machine.ts` decides every move of an order,
  as the intent state machine decides an intent's; the order store writes the moves under their
  versions and moves an order into `active` only on its `autoOrder` intent's confirmation, for an
  agent that is not frozen. A freeze and an unfreeze carry their order moves in their own write.
  A new trigger adds its rule, a row of `order-machine.test.ts` and a case of the property test.
- An order's fill (`src/orders/fill-orders.ts`, decision 0195) is a `buy` or `sell` intent the
  money path runs with `authorizedBy: { order }`, in the order's mode, and no card. `fill-request.ts`
  sizes it, and `fill-bounds.ts` holds its chosen quote to every bound of the order at `simulated`,
  in the agent's line of confirmations with the rolling cap; a breach ends it `failed_check` with
  the bound. A paper fill writes its order's move, its `order_fills` row and the moves that end the
  other exit orders of a position it emptied with its own move (`fill-on-paper.ts`). A live fill
  signs under its fill grant (`executor/fill-terms.ts`, decision 0210), holds its agent's line in
  the store until it settles, or while a dropped one is watched (`fillsInFlight`, decision 0211),
  and is counted on its order by the executor's writer as it reconciles or lands late
  (`fill-landed.ts`, the order move `fill_landed`). Its terms hash (`fill-terms-hash.ts`) is stored
  as it is confirmed; a sale that cannot finish resets its approval (`executor/reset-approval.ts`). While the engine's
  `liveOrderFills` stays off, `order/create` refuses a live price order (`order.live_fills_off`,
  decision 0197), a live order made before skips, and the money path ends a live fill
  `failed_check` with `live_fills_off`; every order skips while the engine is locked, before any
  intent. `order/create` and `webhookRule/create` refuse a slippage above the agent's limit for the
  pair the fills trade (`order.slippage_limit`, `slippage-refusal.ts`, decision 0362), and
  `order/create` an end past the agent's `orderExpiryDays` (`order.expiry_limit`,
  `expiry-limit-refusal.ts`, decision 0364). A fill has 30 seconds; one that throws or runs
  past them is a skip, `fill_failed` (`fill-faults.ts`). A skip's row and its notices land with
  the move that ends its intent: the one writer of intents adds them (`fill-ends.ts`), and the
  start repairs what a stop left (`repair-order-fills.ts`). A change to a bound changes
  `fill-bounds.property.test.ts`, and a change to the fill path `fill-orders.property.test.ts` and
  `fill-sequences.property.test.ts`.
- DCA orders (`src/orders/dca-orders.ts`, decision 0246) buy on their period, which the schedule
  queue's timer runs: the next period is kept in the order's trigger state before each buy, a
  period on time buys through the order fills with no trigger price, and a period more than 60
  seconds late is a `missed` skip, never bought. A fill keeps a DCA order's period; only a price
  order is disarmed by its fill.
- Copy orders (`src/orders/copy-*.ts`, decisions 0260 and 0261) copy their leader's trades the
  leader watcher stored, which `copy-orders.ts` reads after the last one each order took: the take
  is kept in the order's trigger state (`copy-state.ts`) before the trade's fill, so a trade is
  copied once; each run first ends the last take by the rows that name it (`copy-takes.ts`): a buy a
  stop cut off is `missed`, and a sale cut off or skipped for a passing reason is sold again a
  minute later, for an hour. At the head of its agent's line, `copy-fills.ts` plans the fill: a late
  buy, an unread share or token and the daily caps skip before any intent, a leader's buy nothing
  values skips as `leader_unpriced`, and a late sale still sells; a buy at the least of its dollars
  per buy and the leader's own buy, a sale of the leader's share of what the order bought. Every
  copy skip is told, five an hour per order with the alerts' notice hour (`notices/notice-hour.ts`),
  the rest in one `notice.copyHeld` (`copy-notice-hour.ts`, `copy-held.ts`). A change to a cap or a
  sale's size changes `copy-orders.property.test.ts`.
- The price triggers (`src/orders/order-triggers.ts`, decision 0196) judge each confirmed price of
  a watched token against its active price orders in `price-triggers.ts`, a pure judgment of
  levels, never of crossings, and hand a triggered order to its fill at once. A trailing stop's
  highest price lives in its order's `trigger_state`, written by `trigger_kept`. One token's
  prices are judged one at a time, in block order, and an order with fills left re-arms only once
  its condition stops holding (decision 0197). A change to a condition changes
  `price-triggers.property.test.ts` and `order-rearm.property.test.ts`.
- The downtime re-check (`src/downtime/`, decisions 0266 to 0268) is told of each start and pause
  by the composition root, and marks the engine alive in `AliveStore`, never while a re-check is
  open. `downtime-check.ts` counts the resumes and keeps the latest one's instant, raised before
  anything awaits and after asking the composition root's pause check: the triggers drop a price
  read before it, and a fill whose trigger fired under an earlier count ends `price_stale` at its
  check. Each price order active at a resume takes its outcome from its first fresh judgment and
  fill, a DCA or copy order from its first skip row of the downtime; only those rows are held for
  the report (`orders/resume-fence.ts`), unannounced until it went out. A change to the fence
  changes `downtime.property.test.ts`.
- The money path (`src/money-path/`) runs the steps of ARCHITECTURE.md section 7 in order and
  reports each outcome to the state machine as a trigger. Only the venues' quotes run before the
  policy, which prices a token without a feed from the first venue's quote; no venue builds until
  the policy passes. The best quote (`choose-route.ts`, decision 0107) then builds and simulates
  every quote and ranks the plans in `rank-routes.ts` by what arrives net of the network fee; a
  change to the ranking changes its case in `rank-routes.property.test.ts`. A quote whose price
  impact is above the agent's maximum is never built, at a re-quote either, and the queue's recheck
  refuses one; with none left the intent ends `failed_check` with `price_impact`.
  A chosen route whose simulation failed ends `failed_check` with that reason right after
  `quote_built`, before any risk check (decision 0145).
  A request it cannot route yet is a protocol error before anything is stored; every
  refusal after that is the intent's state. What it reads about wallets outside the store comes
  through `WalletFactsSource`, and a fact it cannot read fails closed (no rescue address).
- The start ends every proposal a stop left before its card (`end-unfinished-proposals.ts`,
  decision 0444): each intent in `proposed`, `checked`, `quoted`, `assessed` or `simulated`, live
  or paper, moves to `cancelled` as `engine_stopping`, with no notice, before the queue takes any
  intent or any order runs; an auto order's or a webhook rule's card ends its order or rule with
  it, as a denied or expired card does. A fill and a token launch past `proposed` are left to their
  own repairs. A running engine never calls it; a change to what it ends changes
  `end-unfinished-proposals.property.test.ts`.
- The execute step (`src/money-path/execute-confirmed.ts`) is the one place a confirmed intent
  goes on: a paper intent to the paper fill, a live one, a rescue in paper mode too (decision
  0100), to the `Executor` port. A paper intent never reaches the executor (spec 6, invariant 3);
  its property test holds that for every kind, mode and state.
- The lock (`isLocked`) says the unlock mode has not given the engine the agent key. Only the
  answer step and the auto test read it: a Confirm of a live intent is refused as `locked` before
  anything is stored, and auto mode leaves a live intent to the owner. Reads, paper intents and
  Cancel never look at it (keys spec, section 3).
- The paper fill (`src/paper/`) moves a confirmed paper intent to `paper_filled` at its confirmed
  quote and records the fill with the move, then records it as a paper execution, valued at the
  sold asset's price then. With no usable price the intent stays `confirmed`: a fill is never
  valued at a guessed price.
- The paper simulation (`src/paper/paper-simulation.ts`) gives a paper intent its paper balances.
  A paper sale of a token whose balance the chain's simulator cannot set (`chain.balance_unset`:
  a reflection or rebasing token) runs nothing and passes as an estimate at the quote's amounts,
  which the card says (`card.warn.paperEstimate`). A live trade always needs its simulation.
- The paper start (`src/paper/paper-start.ts`, decision 0450) opens the starting balances once for
  each agent not archived whose wallets hold no paper position, arrival or execution, through the
  paper portfolio's `start`, one try, a lost race counted as started. It never touches an agent
  with a paper record; the composition root runs it when the engine serves and every minute.
- The paper portfolio is the agent's wallets' paper positions: a paper intent's native balance is
  its paper position of the native coin. A reset empties every paper position of the agent's
  wallets, P&L too, and opens the starting balances in its first wallet, each at its price when it
  arrives; with no usable price it changes nothing. It never touches a live position or the mode.
- `agent/goLive` is the only operation that switches an agent to live, and only once its default
  wallet holds funds; `agent/goPaper` brakes. Intents keep the mode they were proposed in. Each
  switch is journaled and pushed as `config/changed`.
- Every change to a setting or a limit (a mode, the approval mode, limits, the send level, the
  address book, the rescue address) goes through `journalConfigChange` (`src/audit/`): it
  journals who made it and where, pushes `config/changed`, then publishes the notices that
  announce it. A new setting's writer calls it too, never the `ConfigJournal` by hand.
  `config/history` reads the journal back, a page at a time, in the order it was recorded. The
  `audit` subpath exports it with the config reload's notices, for the composition root.
- The approval mode (`src/approval/`, exported as `@binference/engine/approval`) is switched only by
  `approval/set`: `auto` needs the `loosen` scope, `manual` needs `confirm`, and every switch raises
  the mode's version, is journaled, pushed as `config/changed` and announced as the
  `notice.approvalMode` notice. The auto test reads the agent's settings from the snapshot of the
  move to `simulated`, never from the start of the run. An auto grant holds for one intent, its
  terms hash and the mode version that authorized it, up to the network fee cap, until its expiry.
  Its type, schema and check live in `@binference/chain`, which the signer's hard rule 5 runs; the
  engine makes grants (`autoModeGrantOf`) and its tests hold them to that check. Its property test
  (`auto-mode.property.test.ts`) runs the whole engine.
- The send level (`src/send-levels/`) changes only through `sendLevel/set` and
  `sendLevel/cancelPending`, which decide with `moveSendLevel` (`src/policy/send-level-change.ts`):
  a stricter level applies at once, a looser one waits 24 hours and needs `loosen`. Every reader of
  a stored level takes the level in effect through `sendLevelAt`, never the row's `level` alone.
  Each change is journaled, pushed as `config/changed`, and announced: a moved level as the
  `notice.sendLevel` notice, a looser level gone before its time as `notice.sendLevelCancelled`.
- An agent's limits (`src/limits/`) change only through `limit/set` and `limit/cancelPending`,
  which decide with `moveLimits` (`src/policy/limit-change.ts`, decision 0111): a clearly stricter
  value applies at once with `confirm`, every other change needs `loosen` and waits 24 hours in
  `pending_limits`, but a venues change that adds only bridge venues, the engine's bridges or a
  venue only a bridge wallet uses, applies at once with `loosen` (decision 0462). `createEngine` wraps the agent store in `withLimitsInEffect`, so every part
  reads the limits in effect, waiting ones folded in at their time; a venue added while a live
  wallet's ceiling leaves its contracts out is `limit.over_ceiling`. A venue that trades on a
  launch's own contracts (`host.hasLaunchContracts`) is `limit.needs_launch_wallet` for a live
  agent without a live launch wallet, needs no ceiling for a paper one or a live one with a launch
  wallet, and keeps an agent without one from going live (decisions 0212 and 0217).
  Each move is journaled, pushed
  as `config/changed`, and announced per limit as `notice.limitChange` and
  `notice.limitChangeCancelled`.
- The runtime's running turns (`src/chat/running-turns.ts`, decision 0442) end a turn whose
  `turn/end` never came, each once: when the runtime exits or starts again, when the agent's next
  turn starts, and `turnLapseMs` after its start, the turn's limit `maxTurnMs` of the protocol, which
  the runtime reads too, and a minute. The chat relay tells every surface with the status line
  `turn.failed.lapsed`, then `chat/turnEnded`, outcome `failed`. Each listener of the lapses runs
  on its own: one that throws is logged and never fails a `turn/start` or the runtime's exit. The
  record keeps the last lapsed turn of each agent, for at most `lapsedAgentsKept` agents, and
  `turn/status` shows no line for such a turn: a restarted runtime's repair of it adds none.
- Alerts (`src/alerts/`, decisions 0244 and 0245) are set with no card and fire through
  `createAlertFiring`, which the watchers call: a price alert at its level on a confirmed price,
  a wallet alert on each matching trade, a launch alert on each launch its filter passes. Each
  fire is one store write under the alert's count of fires, with its row in `alert_fires` and its
  wake-up, which the engine skips first for an archived or frozen agent or a spent budget and
  which always starts its turn marked. An alert sends at most five notices an hour; the rest are
  counted in its notice hour and told once (`tell-fire.ts`). What a watcher hands is put in
  canonical form first, and an archived agent's alert ends at its next match. The firing holds no
  intent store, executor or venue, and `alerts-move-no-money.property.test.ts` holds that no alert
  reaches the money path.
- Webhook alerts (`src/webhooks/`, decisions 0299 and 0333): `createWebhookIntake` hashes the
  secret, reads the rule by id and compares the hashes in constant time, with a decoy's for an
  unknown rule, so a wrong secret and an unknown rule do the same work before the same
  `not_found`. Only then is the body parsed: any body is an alert, kept as text or base64, and only
  a JSON object's `id` is read from it. The `WebhookAlertStore` judges a repeat and the rate on the
  rule's accepted alerts and writes the alert's row, and an accepted alert's inbox entry with its
  body, in one write; nothing there reaches the money path.
- Webhook rules (`src/webhooks/`, decisions 0336 to 0338 and 0342) are made by the owner's
  surfaces only, in their agent's mode, a live one only while the engine's `liveOrderFills` is on,
  each with one card that a `webhookRule` intent carries; the `WebhookRuleStore`
  moves a rule into `active` only on that card's confirmation, for an agent that is not frozen. A
  rule's secret comes from `secretRandom`, the OS generator the composition root passes, never
  `random`; only its SHA-256 is kept. `createWebhookFills` fills each accepted alert in its agent's
  line of fills, which the order fills share (`OrderFills.inLine`), sized and held to the rule's
  bounds by the same `fill-request.ts` and `fill-check.ts` as an order's, with
  `authorizedBy: { webhookRule, event }`; the paper fill marks the alert filled and counts the fill
  on the rule in its own move (`rule-fill-on-paper.ts`), so an alert fills once. One that cannot
  start within a minute of its arrival, or stamped later than now, is `late`; one the engine was
  locked for as it arrived is `engine_locked`; one its rule's old URL took, by its row, is
  `url_rotated`. A run fills each agent's alerts in arrival order, four agents at once; an entry
  that fails three runs ends `fill_failed`, a fill past its deadline cancels its intent, and the
  start cancels what a stop left (`repair-rule-fills.ts`). The fill that uses a rule's last fill
  ends the rule. A live rule's fill signs under a fill grant with the rule as its source
  (`executor/rule-fill-terms.ts`), its terms hash a `ruleFill` document
  (`rule-fill-terms-hash.ts`), holds its agent's line as an order's does (`rule-fill-line.ts`),
  and the one writer of intents ends its alert with the move that ends it (`rule-fill-end.ts`),
  counting it on its rule as it reconciles (`rule-fill-landed.ts`), and its rule's fifth failure
  since its last fill ends the rule in that move. Once a live fill is confirmed, nothing else ends
  its alert: the runner leaves it to the fill (`isLeftToItsFill`), and the store refuses a skip
  over it. A change to a bound or the
  window changes `webhook-fills.property.test.ts`.
- Launches (`src/launches/`, decisions 0254 to 0256) are what the launch feed stored behind the
  `LaunchStore` port: `launch/list` and `market/scan` with `source: launches` read them, their
  filters naming only launchpads the venue host runs, and `tellLaunches` pushes each launch stored
  new as `launch/new` and hands it to the launch alerts, in block order. Nothing here reaches the
  money path.
- Schedules (`src/schedules/`, decisions 0231 to 0233) are set and cancelled with no card,
  journaled under `agents.<name>.schedules` and announced as `notice.scheduleSet` and
  `notice.scheduleCancelled`. `nextCronRun` works out each next run on the wall clock of the
  schedule's zone or `owner.timezone`: a skipped wall time runs at the jump, a repeated one at its
  first occurrence. `runSchedules` runs each schedule whose time came once, however many runs it
  missed, and stores its `inbox/scheduleDue` in the same write as the run, unless the agent is
  archived, frozen or out of model budget, its last wake-up still waits, or its inbox is full;
  each run, sent or skipped, is recorded with its reason.
- Daily summaries (`src/summaries/`, decision 0273) only read and tell: `createDailySummaries`
  claims each agent's row of today's owner's date in `DailySummaryStore` before it publishes
  `notice.daily`, and never claims a date at or before the latest, so a summary goes at most once
  per date across a restart and a move of `owner.timezone`. Its due time follows the schedules'
  wall clock rules (`summary-due.ts`); its facts (`summary-facts.ts`) keep live and paper apart and
  read the holdings as `portfolio/get` does; `daily-notice.ts` draws the notice and judges an idle
  agent, which gets none. Nothing there reaches an intent, an order or the agent inbox.
- The agent's API calls (`src/http-requests/`, decision 0411): `request-plan.ts` decides before
  anything is sent, from the URL, the stand-ins, the caller's turn mark and each credential's
  hosts; a refusal is an answer of kind `refused`, a refused address `request.address_refused`.
  A value is read only through the `reveal` the composition root hands in, lives in memory for the
  one request, and is masked back out of the answer (`answer-view.ts`); a failure is answered by
  its code alone, and the log line names the method, the host, the status or code and the time.
- Names (`src/names/`, decision 0306): `name/resolve` asks the `NameResolver` whose suffix the
  name ends with, every call, and maps its answer to the protocol's codes; a resolver that rejects
  is `name.resolver_down`. `recheckName` (exported from `@binference/engine/sends`) is the second
  read of a send by name before it signs: only the card's address, still a plain account or a
  smart-account wallet as the card showed it, passes.
- Identity (`src/identity/`, decisions 0334 and 0335): an agent registers only once its owner
  opted in through `identity/allow` (`allow-identity.ts`), which writes the registry's one call
  into the main wallet's ceiling with the owner key, as `ceiling/set` writes one, read back,
  journaled and announced; once its identity is stored, `ceiling/set` and a destination save leave
  the registry out (`identityVenuesDone`). No venue rule judges a registration. `identity/register` runs the owner's
  registration alone (`intent.owner_only` for the agent runtime and MCP clients) through the
  `IdentityHost`, the only caller of the identity plugins, which copies every answer through its
  schema and holds each built call to its file and wallet. A registration resolves the agent's main
  wallet, refuses before anything is stored an agent whose identity binference holds or whose
  wallet the registry reads holding one (`intent.identity_exists`) or one with a registration
  that has not ended (`intent.identity_pending`, proposals taken one at a time), quotes its registration file,
  holds the registry to its tested version (`registry_changed`) and the wallet's stored ceiling to
  its call (`identity_ceiling`), and opens a card that never passes the auto test. The queue
  reads the registry again (`identity_refused`), and the reconciliation reads the landed
  registration back and stores its identity in the move to `reconciled`; one read back otherwise
  stores none and tells the owner with `notice.identityMismatch`.
- The address book lives in the agent's settings: the policy reads every live entry, on every
  chain, and counts one as saved only once the owner key put it in the ceiling. Level 2 lets a send
  pay an entry only from its `usableAtMs`, 24 hours after it was saved. Its handlers
  (`src/address-book/`) list entries and remove one as braking, with `confirm`, journaled; adding
  one saves it in the ceiling, so it needs the owner key.
- The rescue address (`src/safety/`) changes only through `safety/setRescueAddress`, with the
  owner key over IPC, and `safety/cancelRescueChange`, which the install store writes as
  `changeRescue` and `cancelRescue` (`src/policy/rescue-change.ts`) decide inside its transaction:
  any new address waits 24 hours, is announced, and can be cancelled, which is announced too. Every
  reader of the stored address takes the one in effect through `rescueAt`. The owner key saves the
  new address in every live wallet's ceiling through the `CeilingEditor` port at once and signs
  ahead the changes that leave the old or the new address out (decision 0110); `Engine.settle`
  sends the first once the change takes effect, a cancel the second.
- A ceiling's contract calls (`src/ceilings/`) change only through `ceiling/set`, with the owner
  key over IPC (decision 0132): the venues and the per-transaction cap of every live wallet of the
  agent, on the chains each ceiling enables. Other chains are `protocol.bad_args`, as a new chain
  needs a new wallet, and removing a venue the agent's limits name, in effect or waiting, is
  `limit.venue_in_use`. Each wallet's stored copy of its ceiling is read back through
  `InstallStore.updateCeiling`, which `limit/set` checks venues against; a change that moved one is
  journaled, pushed as `config/changed`, and announced as `notice.ceilingChange`.
- A wallet's key leaves custody only through `wallet/exportSealed`, a read over IPC with the owner
  key (decision 0131): custody seals it with HPKE to the recipient key the CLI made, and the engine
  passes the sealed key on and keeps it nowhere, not in the idempotency store either.
- A machine's agent key leaves the wallets only through `signer/revoke`
  (`src/operations/revoke-signer.ts`), with the owner key over IPC (decision 0140): custody removes
  it from every live wallet through the `SignerRevoker` port, never this engine's own key
  (`signer.own_key`) and never a wallet's last signer (`signer.last_signer`), and the removal is
  announced as `notice.signerRevoked`.
- A freeze (`src/safety/freeze-agents.ts`, `safety/freeze`) is one write of the intent store's
  `freeze`: each agent marked frozen, keeping the time of an earlier freeze, and each unsigned
  intent of theirs moved to `cancelled` by the state machine, a rescue excepted (decision 0099),
  with the freeze's own ledger entries; a write another write beat is read and tried again. A
  whole-install freeze also marks the install frozen, and the agent store creates every agent
  frozen while it is. Each newly frozen agent is announced with `notice.frozen`. The policy's `frozen` rule keeps every
  later intent and auto order fill of the agent out.
- The breaker (`src/breaker/`, `src/safety/follow-breaker.ts`, decisions 0439 to 0441) is a
  profile part, `BreakerSource`, that the engine reads at the start, before the unlock and any
  recovery, and every second, each read within 2 seconds of the clock (`breaker-read.ts`), one
  look at a time (`breaker-looks.ts`). A pull or a lift applies once per version, as one write of
  the intent store's `freeze` with its `breaker` part, planned on the version the install holds:
  the install's own mark (`breaker_at`) holds every agent apart from the owner's freeze
  (`frozenAtMs` is the earlier of the two, `ownFreezeOf` the owner's own), every unsigned intent
  but a rescue is cancelled, orders pause and turns stop. The pull and the lift are each told
  once, and the lift tells each approval a live fill left standing while the breaker held
  (`breaker-approvals.ts`), since the reset of decision 0211 cannot sign by then: a version is
  marked told (`InstallStore.tellBreaker`) after its notices go, so a fault between them tells it
  again, and a look tells one that waits first. A lagging copy or an unread source changes
  nothing. Only a lift ends the breaker's hold and only the owner's unfreeze ends the owner's;
  while the breaker holds, an unfreeze, its card's Confirm and a config change are
  `safety.breaker`, and the policy's `breaker` rule comes first.
  A change to either freeze changes `breaker-freeze-property.ts`, which runs on the fakes and on
  SQLite.
- A rescue (`src/safety/`, `safety/rescue`) is one live intent stored under the first wallet that
  moves something and whose agent is active, whatever the agents' modes, freezes and send levels.
  It plans every wallet of the install on the rescue address's chain: each token the registry
  lists or the wallet holds a live position in, whole, and the native coin above the agent's gas
  reserve, never a sale. Its quote is a `RescueQuote` in the `quote` column, so the card's terms
  hash binds every move and the wallet that signs it; each wallet's sends are simulated, and a
  move that would not run as planned is left out. While a rescue has not ended, `safety/rescue`
  answers that one. A confirmed rescue is announced with `notice.rescue`.
- An unfreeze (`src/safety/`, `safety/unfreeze`, decision 0128) is one live `unfreeze` intent of the
  owner's: it runs to its card at once, with its `UnfreezeQuote` (the agents and whether the
  install's freeze lifts) in the `quote` column, and never passes the auto test. The tap's execute
  step writes it with the intent store's `freeze`, `isFrozen: false`, which moves it from
  `confirmed` to `reconciled` on `unfreeze_written`; the executor never takes one. Each unfreeze is
  announced with `notice.unfrozen`.
- A config change (`src/config-changes/`, decision 0393) is one live `configChange` intent, from
  `config/propose` of the owner or the agent runtime, never an MCP client: it runs to its card at
  once with its `ConfigChangeQuote` (each key before and after, and whether a restart applies it)
  in the `quote` column, and never passes the auto test. The engine holds no config: the
  `ConfigChanges` the composition root hands previews a patch, reads the config for `config/view`
  and applies a confirmed change, refusing it as `config_moved` or `config_invalid`, which end the
  intent `failed_check` on `config_refused`; an applied one moves to `reconciled` on
  `order_written`. A change a stop left `confirmed` is applied before the next proposal.
- `safety/status` (`src/safety/safety-status-handlers.ts`) reads, for any surface with `read`:
  whether anything is frozen, the install's freeze, each frozen agent not archived with its time,
  the rescue that has not ended, and the rescue address in effect with a change that waits.
- The executor runs a confirmed rescue (`src/executor/execute-rescue.ts`) wallet by wallet, each
  on its own queue, each step a `send` its move's wallet signs to the address the card confirmed,
  which must still be the rescue address in effect. A failed step is tried again up to three
  times once its transaction is final, and a restart goes on from where it stood without signing
  a sent step again. It reconciles once its landed sends are stored as departures
  (`src/executor/reconcile-rescue.ts`).
- The low-gas alert (`src/gas/`) reads each live wallet's native balance as the money path
  resolves a proposal, and announces `notice.lowGas` once the balance is below twice the reserve,
  then not again until a reading shows it back at or above that. It keeps that memory in a bounded
  set and never throws; the policy, not the alert, keeps trades out of the reserve. `checkGas`
  (`check-gas.ts`) hands the same alert a reading of every wallet of every live agent, on each
  chain the agent keeps a reserve on, for the composition root's timer; a failed read is thrown
  once every wallet is read.
- Notices (`src/notices/`, exported as `@binference/engine/notices`, decision 0133):
  `noticeRecordOf` gives a notice its kind, its level and a `queued` delivery for each chat
  surface, and `createNoticeHandlers` answers `notice/list`. The composition root's notice log is
  their one writer. A surface moves a delivery only through `NoticeStore.move`, from the state it
  read, and back from `unknown_after_send` to `queued` only when the surface answered a refusal,
  so nothing went out. Each agent's notice settings (`notice-settings.ts`, decision 0185) name the
  kinds it muted; `isNoticeMutedFor` is the log's check, and a security notice is never muted.
  `notice/getSettings` and `notice/setSettings` read and journal them.
- The operation handlers (`src/operations/`) have the protocol server's handler shape, call the use
  cases and map their outcomes to protocol error codes; they hold no rule of their own.
- Button surfaces (`src/surfaces/`, exported as `@binference/engine/surfaces`) read cards and
  answer presses; they decide nothing. What every surface shows alike, such as an agent's limits
  (`limitLines`), is drawn there once. The owner's Telegram fast commands run their operations
  through `createOwnerCalls`, only for the owner's numeric Telegram id, as the caller
  `{ kind: "telegram" }` with `read` and `confirm`: what they change is journaled, ledgered and
  announced as done from Telegram, and an operation joins `ownerChatOperations` only when its
  scope is one of those two, such as the cancels of a rescue address, looser limits or a looser
  send level that wait, which a notice's button runs (decision 0474). The exceptions are `config/change` with one patch of
  `ownerChatPatchSchema`: `owner.locale` or one key of `telegram.replies` (decisions 0134 and 0377), any other patch from the chat `auth.scope`; and
  `config/propose`, a `propose` operation whose change waits for the owner's tap on its card (decision 0393), and
  `engine/restart`, the owner's `/restart` (decision 0395). A card version is drawn from the stored intent, a press is
  answered only for the owner and only through the answer step, and every card version carries a
  callback reference from the `Random` port, never an id.
- The wallet queue (`src/wallet-queue/`, exported as `@binference/engine/wallet-queue`) runs one
  work per account at a time and is the only way to take a nonce and store a signed transaction.
  It gives nonces by the lowest free nonce rule in `lowest-free-nonce.ts`, which the fake and the
  SQLite store both call, and keeps nothing across a restart that the store does not hold. A
  node's pending count past the mined count by a nonce no stored transaction of the wallet holds
  is refused as `wallet_queue.nonce_ahead`, so no step signs at a nonce that leaves a gap. A
  change to the rule changes its property test and the `TransactionStore` contract suite.
- The executor (`src/executor/`, exported as `@binference/engine/executor`) runs a confirmed live
  intent on its wallet's queue and moves it only through the stored intents. Everything that can
  refuse before a signature (the `queue_took` check, a draft that would fail, a fee per gas above
  the network fee cap) runs before the move to `executing`, so such an intent stays `confirmed` with
  nothing signed; one above the cap tries again each block until the fee falls, and a tapped one
  whose confirmation runs out meanwhile gets the next card version with `notice.feeAboveCap`
  (decision 0143). No step or replacement is signed above the cap. Each step's raw bytes are stored
  before any send; a send no relay accepts goes again with the same stored bytes. A stuck step
  follows spec 6, section 6 in `stuck-rules.ts`, only on its wallet's slot: the same bytes again
  while it still runs, a speed-up after `replaceAfterBlocks`, a cancel once it would fail, each at
  its nonce for at least `leastReplacementFee` and never above the network fee cap. A step every
  relay turns away for `droppedAfterBlocks` blocks, its nonce still free by the latest and the
  pending count and none of its transactions known to a node, is dropped: its nonce goes to the next
  step and the intent ends with `stuck_dropped` (decision 0115). A step no rule can move waits as
  long for that, then hands over at the seam `executor.step_stopped` logs and holds its wallet's
  queue, with `notice.walletHeld`, until a block holds it or the drop rule drops it. Reconciliation
  reads what each final step moved only through the `ReceiptReader`, records the trade in the
  positions before the move to `reconciled`, and finds it stored after a restart, so a trade is
  recorded once. `recover` signs nothing: each stored step is looked up by hash and nonce (spec 6,
  section 7). The watch and recovery read every transaction of a step's nonce, so whichever lands is
  the step's, and a landed cancel ends the intent with `stuck_cancelled`; recovery never replaces a
  stuck step. A step that is never signed, at a run or found at recovery, ends the intent through
  `step_unsent`: `cancelled` when no step was signed, `failed_onchain` once one landed (decision
  0109). A confirmed intent whose confirmation or auto grant ran out while the engine was stopped or
  locked expires at recovery, through `authorization_lapsed` (decision 0120). `close` follows the
  engine's shutdown order (ARCHITECTURE.md section 24): it takes nothing more, every wait ends and
  no step or replacement starts, while a signature or a send under way runs to its end within the
  shutdown's budget.
- A lost lease (`store.lease_lost`, `store.lease_mismatch`, `src/records/lease-lost.ts`,
  decision 0436), and a commit the database could not tell about (`store.commit_unknown`, decision
  0438), are no fault of a step, a fill or an intent: every catch of the money code that turns a
  throw into a stored end, a skip, a count, another try or a normal answer calls
  `throwIfLeaseLost` first, so the run stops where it stands and writes nothing after it. The
  executor logs it as `executor.lease_lost` with its code, and the install's next start recovers
  the intent.
- The risk step (`src/risk/`, exported as `@binference/engine/risk`) weighs the token a quoted
  trade buys; a sale passes it, and its own simulation decides. A token the registry lists passes
  without asking anyone. Any other needs a report from every required `TokenRiskSource`, each
  through the `RiskCacheStore` under its own timeout, and the round trip: a buy, a transfer and a
  sale from two accounts the chain's family makes fresh from the `Random` port, built on the
  trade's own venue and run through the `TxSimulator` port. Each leg's tax is read from the
  transfers alone (`leg-taxes.ts`, `sale-tax.ts`), never from a source's figure. The verdict
  (`risk-verdict.ts`) stores the first of spec 6's risk reasons that holds; a source or a round
  trip that cannot answer is a refusal, never a throw. A new finding that blocks adds its check
  there, a case in `risk-verdict.test.ts` and, for a tax rule, a property case.
- The simulation check (`src/simulation/`, exported as `@binference/engine/simulation`) reads
  what a quote's steps do only through the `TxSimulator` port, compares accounts through the
  chain's family, and never counts the network fee among the transfers. A new check is a
  `SimulationMismatch` code, a case in `check-effects.test.ts` and a property case.
- The CSV export's header is a tax tool's import format, so it stays English in every language.
  The tax export holds live executions only; paper executions get their own export.
- Tests sit beside the code as `*.test.ts`; invariants of spec 6 live in
  `*.property.test.ts` files.
