# Spec 8: the agent runtime

Status: accepted by the owner on 2026-10-11, with the recommendations of its open questions. Its
proposal rule is [decision 0167](../DECISIONS.md#d0167), accepted on 2026-10-10. Amended by
[decision 0191](../DECISIONS.md#d0191) (usage records and the loop notice) and
[decision 0207](../DECISIONS.md#d0207) (where skills live, how they are read and installed) and
[decision 0221](../DECISIONS.md#d0221) (the model check) and
[decision 0247](../DECISIONS.md#d0247) (the alert and schedule tools) and
[decision 0415](../DECISIONS.md#d0415) (deleting chats) and decisions
[0428](../DECISIONS.md#d0428) to [0430](../DECISIONS.md#d0430) (listed MCP servers). Made with
decision [0431](../DECISIONS.md#d0431), accepted by the tech lead on 2026-11-13: the wait for a turn
quota. Made with decision [0437](../DECISIONS.md#d0437), accepted by the tech lead on 2026-11-13: a
propose call answered `protocol.outcome_unknown` is a proposal whose outcome is unknown
(section 6.1).

The agent runtime is the process that runs each agent's model loop: sessions, context, tools,
compaction and model calls ([ARCHITECTURE.md section 4](../ARCHITECTURE.md#section-4)). It is a
client of the engine like any other, with the scopes `read`, `propose` and `agent`
([spec 1, section 4.1](protocol.md#section-4-1)). It holds no key, confirms nothing and writes no
money state. It owns `agent.sqlite` ([spec 3, section 3](database.md#section-3)), and reads each
agent's workspace files from the engine with `agent/readFile` ([decision 0200](../DECISIONS.md#d0200)).

<a id="section-1"></a>

## 1. Words

- **Session**: one conversation between the owner and an agent (`ses_…`). An agent has one open
  session at a time, shared by every surface: Telegram, the console and terminal chat show the same
  conversation. `chat/clear` closes it and opens the next.
- **Turn**: one run of the loop (`trn_…`), from the messages that start it to its end. A turn makes
  model calls and runs tool batches.
- **Model call**: one request to a model and its streamed response.
- **Tool batch**: the tool calls of one model response.
- **Agent inbox**: the engine's durable store of messages for the runtime (section 3.2).
- **Chat queue**: the runtime's durable queue of messages taken from the agent inbox, one per open
  session, width 1 (section 3.4).
- **Merge point**: a place in a turn where a waiting message may join it (section 3.4).
- **Committed turn**: a turn in which a propose tool's body started (section 6.1).
- **Transcript**: a session's append-only events in `transcript_events`.

<a id="section-2"></a>

## 2. The process

<a id="section-2-1"></a>

### 2.1 Start

- The engine starts one runtime process per install, for all its agents, as a child process with
  pipes only the engine holds and an empty environment. The runtime reads no environment variable,
  no config file, no `engine.sqlite`, nothing in `keys/` or `auth/`.
- It starts after the protocol server listens, so it can connect, and it runs whether the engine is
  locked or not: a proposal waits for the keys like any other.
- At each start the engine makes a new client token for it (`tokens.kind` `runtime`, scopes `read`,
  `propose` and `agent`), stores only its hash, and revokes the previous runtime token in the same
  write. The token lives in the two processes' memory only.
- Node's permission model limits the runtime's files to its own package, `agent.sqlite` and
  `workspace/`, and lets it start no child process. The agent's shell commands run in the shell
  host the engine starts, behind the wall of [decision 0378](../DECISIONS.md#d0378), never in the
  runtime.
- Start order inside the runtime: read the `start` line, open and migrate `agent.sqlite`, take the
  writer fence, repair unfinished turns (section 2.4), connect to the engine, subscribe to `inbox`,
  read the untaken messages with `inbox/list`, then write `ready`.

<a id="section-2-2"></a>

### 2.2 The control pipe

The engine and the runtime also talk over the child's standard input and output, one JSON line per
message, zod-checked on both sides. Everything else goes over the protocol.

| Line            | From    | Fields                                                                                                    |
| --------------- | ------- | --------------------------------------------------------------------------------------------------------- |
| `start`         | engine  | `token`, `endpoint` (the IPC address), `paths` (`agentDb`, `workspace`), `settings`                       |
| `settings`      | engine  | `seq`, `settings`, sent again whole after a reload changes a key the runtime uses                         |
| `route`         | engine  | `id`, `op`, `args`, `origin` (`owner`, `agent`, `untrusted` or `system`): a routed operation (section 10) |
| `stop`          | engine  | none: the shutdown order has begun                                                                        |
| `ready`         | runtime | `version`, `schemaVersion`                                                                                |
| `settingsTaken` | runtime | `seq`: the runtime applied the `settings` line of that number                                             |
| `routeReply`    | runtime | `id`, then `result` or `error` (a spec 1 error)                                                           |
| `health`        | runtime | `runningTurns`, `waitingMessages`, `lastModelError?`, `listedMcp?`; every 10 seconds                      |

Each `settings` line carries a `seq` that rises with each line, and the runtime answers it with
`settingsTaken` once it applied the settings; a start's `ready` says the same of its start line's
settings. The engine's switch of listed MCP servers (section 5.5) turns an agent off only on that
answer.

`settings` holds what the runtime needs and nothing more: `models` (spec 2, section 6.3) with each
provider's key already resolved from its secret source, `chats.newMessageMode`, the search
providers and their keys, the owner's locale and timezone, and `network`: the owner's proxy as the
engine read it from its secret source (its URL, or `unread`, which holds every request it would
carry) and `network.noProxy`, by which the runtime sends its outbound requests as the engine does.
On Cloud it also holds `listedMcp`: the MCP listings in force, each with the agents that have it
on (section 5.5); the self-hosted engine sends none. A reload applies to the next model call; a
running call keeps its settings.

`health` carries `listedMcp` while an agent's listing rests or has a tool off: the agent, the
listing, its state and the reason, at most 64 entries (section 5.5).

<a id="section-2-3"></a>

### 2.3 Health, restarts and stopping

- **Health.** `binference status` shows a `runtime` signal: `ok` after `ready`, `fail` while the
  process is down or starting, with the time it went down. A runtime that writes no `ready` within
  30 seconds of its start is killed, and the start counts as failed.
- **Restarts.** When the runtime exits, the engine starts it again at once, then after 2, 4, 8, 16,
  32 and 60 seconds for each failure that follows, and every 60 seconds after that. A runtime that
  stayed up 10 minutes resets the wait. While it is down, routed operations fail
  `runtime.unavailable`, `chat/post` is still stored, and the engine keeps every inbox message.
- **Stopping.** The runtime stops first in the engine's shutdown order
  ([ARCHITECTURE.md section 24](../ARCHITECTURE.md#section-24)). On `stop`, it ends each running
  turn as `inbox/stop` does (section 4.4) but keeps the waiting messages for its next start,
  waits up to 5 seconds for a propose call already sent, closes `agent.sqlite` and exits. The engine
  kills it 10 seconds after `stop`.
- **Writer fence.** Each start raises the fence in `agent.sqlite`'s `meta`, and every transcript
  write checks it in its transaction, so a runtime left over from before can write nothing.

<a id="section-2-4"></a>

### 2.4 After a crash

Before `ready`, the runtime repairs each turn with no `ended_at`:

1. Every tool call without a result gets one. A propose call whose committed mark is stored gets
   "the outcome of this proposal is unknown after a restart; it was not sent again". Any other
   call gets "not run: the agent restarted".
2. The turn ends `failed`, and its `turn/end` is sent once the runtime is connected, after the
   status line `turn.failed.proposalUnknown` when a propose call's outcome is unknown, else
   `turn.failed.engine`. The engine shows neither for a turn it ended itself when the runtime
   exited, which already showed `turn.failed.lapsed` (decision 0442).
3. Nothing is proposed again. The new start has a new token, so the engine's idempotency store,
   kept per credential, could not catch a second send. If the proposal reached the engine, its
   settle message arrives as usual and starts a turn (section 3.3).

The messages the unfinished turn took stay in it. Waiting messages stay in the chat queue, and
untaken ones come back from `inbox/list`.

<a id="section-3"></a>

## 3. Sessions, the agent inbox and the chat queue

<a id="section-3-1"></a>

### 3.1 Sessions

- The engine names sessions and reserves turn ids, so `chat/post` and `chat/clear` answer while
  the runtime is down. The open session of each agent is `agents.chat_session_id` in
  `engine.sqlite`; the first message opens one.
- The runtime keeps each session's row, turns and transcript in `agent.sqlite`, under the engine's
  ids. `sessions.surface` and `conversation` record where the session began.
- `chat/clear` stores an `inbox/clear` message and a new session id in one write.

<a id="section-3-2"></a>

### 3.2 The agent inbox

- Every message for the runtime is a row of `agent_inbox` in `engine.sqlite` (`msg_…`), written in
  the transaction of the event that causes it: before `chat/post` replies, with the intent's
  terminal state, with the schedule's run. The engine then pushes it on the `inbox` topic.
- Each message that can start a turn carries a turn id the engine reserved for it. `chat/post`
  answers that id: the turn the message starts if it starts one. A message that joins a running
  turn leaves its reserved id unused.
- The runtime writes each message it receives into its chat queue, then calls `inbox/take` with
  its id; the engine sets `taken_at`. A message already in the queue is ignored, so a message
  pushed twice or read again from `inbox/list` is taken once.
- On start and after a `resync`, the runtime reads every untaken message with `inbox/list`, in the
  order they arrived.
- A message the runtime cannot write into its chat queue stays untaken in the engine's inbox for
  the next listing, with a log line naming its agent and the error's code; the start and the
  messages after it go on. A message the engine or the chat queue held from before
  [decision 0416](../DECISIONS.md#d0416) is taken with U+FFFD in place of each U+0000.
- The engine keeps at most 200 untaken messages per agent. Past that, `chat/post` fails
  `protocol.busy`, and a message the engine makes is dropped and logged; its facts still reach the
  owner as cards and notices.

<a id="section-3-3"></a>

### 3.3 Inbox messages and what each starts

Every message carries `message`, `agent`, `session` and `at`; one that can start a turn also carries
its reserved `turn`.

| Kind                  | Sent when                                                                                                                             | Its own fields                                                                                                                                                                                                                                                                                                           | What it does                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `inbox/message`       | The owner writes on a surface, or presses a button of the agent's question                                                            | `text`, `images?`, `surface`, `answer?` (`{ question, choice }`), `outsideContent?` (set on words the engine wrote that hold outside content, such as a helper's report, [decision 0403](../DECISIONS.md#d0403)), `goalTurn?` (binference's words for the chat's next goal turn, [decision 0407](../DECISIONS.md#d0407)) | Starts a turn, or joins the running one (section 3.4)                                                        |
| `inbox/intentSettled` | An intent the agent runtime proposed reaches a terminal state ([spec 6](intent-states.md#section-2))                                  | `intent` (an `IntentView`), `shownReceipt?` (the receipt line its closed card ends with, as the owner reads it, which the turn counts as shown, [decision 0458](../DECISIONS.md#d0458))                                                                                                                                  | Starts a turn: the agent reports, and may propose its next step                                              |
| `inbox/orderSettled`  | An auto order the agent runtime created leaves `awaiting_confirmation`: `active`, `cancelled` or `expired`                            | `order` (an `OrderView`)                                                                                                                                                                                                                                                                                                 | Starts a turn                                                                                                |
| `inbox/scheduleDue`   | A schedule's time comes ([ARCHITECTURE.md section 26](../ARCHITECTURE.md#section-26))                                                 | `schedule`, `prompt`, `due`, `outsideContent`                                                                                                                                                                                                                                                                            | Starts a turn; skipped while the budget is spent or the agent is frozen                                      |
| `inbox/alertFired`    | An alert with `wake` fires (spec 1, section 8.4)                                                                                      | `alert`, what fired it, `outsideContent` (always set)                                                                                                                                                                                                                                                                    | Starts a marked turn; skipped while the budget is spent or the agent is frozen                               |
| `inbox/resumeReport`  | The engine was off, paused or had its clock set back, and re-checked the agent's auto orders ([decision 0267](../DECISIONS.md#d0267)) | `cause` (`start`, `wake`, `clock`), `offFrom`, `offMs`, the counts of `notice.resumed` for the agent's own orders, and `orders` (at most 50: `order`, `kind`, `outcome` (`filled`, `sent`, `skipped`), `reason?`)                                                                                                        | Starts no turn; the next turn takes it as a line before its messages; a newer one replaces one still waiting |
| `inbox/stop`          | `chat/stop`, a freeze of the agent or the install                                                                                     | `reason` (`owner`, `freeze`)                                                                                                                                                                                                                                                                                             | Ends the running turn and drops the messages that waited before it (section 4.4)                             |
| `inbox/clear`         | `chat/clear`                                                                                                                          | `next` (the new session)                                                                                                                                                                                                                                                                                                 | Ends the running turn, drops the waiting messages, closes the session; the next message opens `next`         |

- An `inbox/message` the engine wrote in the owner's place carries `fromEngine`
  ([decision 0443](../DECISIONS.md#d0443)): the answer to a credential request, the end of an
  image or media job, a command or a helper, and a goal turn's words. The model reads it, and a
  settle message, a schedule's or an alert's wake-up and a resume report, in the owner's role.
- A skipped message is marked dropped in the chat queue with its reason; nothing tells the owner
  twice, because the engine already sent the notice that explains it.
- A schedule's run stores no `inbox/scheduleDue` while its agent is archived or frozen, while its
  budget of the day is spent, or while the schedule's last wake-up is untaken; the run is recorded
  as skipped ([decision 0232](../DECISIONS.md#d0232)). `due` is when the run was due, earlier than
  `at` for a run missed while the engine was off or locked. The model reads the prompt with the
  schedule's id and `due`.
- In a settle message, an asset the registry does not list shows by its address with the words
  "unlisted token", never by the name or symbol its deployer chose (section 5.4).
- A question's answer arrives as `inbox/message` once: the engine passes on the first press of a
  button and ignores the rest, and a press after the session was cleared does nothing.

<a id="section-3-4"></a>

### 3.4 The chat queue and its modes

The chat queue holds the messages of the open session that no turn has taken yet, in arrival order.
At most one turn runs per agent, and at most 4 across the install; a turn that cannot start yet
waits.

`chats.newMessageMode` ([spec 2](config.md#section-6-6)) decides what a message does while a turn
runs:

- **`merge`** (the default): the message joins the running turn at its next merge point, while the
  turn is not committed. The merge points are:
  1. before each call of an ordered batch except the first: the calls not started yet get the
     result "not run: a new message came in", and the batch ends there;
  2. after a batch, before the next model call;
  3. when a model response has no tool call and would end the turn: the turn makes one more model
     call with the message.

  A batch that runs in parallel is never cut; its merge point comes after it. A message that
  arrives in a committed turn waits, and starts a new turn after it. A message with images never
  joins: it waits for the next turn ([decision 0227](../DECISIONS.md#d0227)).

- **`after`**: the message waits for the running turn to end and starts the next one.

When a turn ends, the next one takes every waiting message, oldest first, up to 20 and through
the first that holds images; the rest wait for the turn after. No message is ever sent into a model response while it streams, and no tool
runs before the response that called it has ended.

The runtime holds at most 200 waiting messages per agent, and stops taking from the agent inbox
while it is full.

<a id="section-4"></a>

## 4. The turn

<a id="section-4-1"></a>

### 4.1 States

| State       | Meaning                                                                            |
| ----------- | ---------------------------------------------------------------------------------- |
| `starting`  | The runtime asked the engine to start it (`turn/start`) and builds its context     |
| `streaming` | A model call runs                                                                  |
| `tools`     | A tool batch runs; no propose call has started                                     |
| `committed` | A propose call's body started; the batch finishes, and no model call follows       |
| `ending`    | The final text, the status line and `turn/end` are being written                   |
| `ended`     | Terminal, with an outcome: `ok`, `stopped`, `failed`, `budget` or `loop`           |
| `refused`   | Terminal: the engine refused to start it; its messages stay or are skipped by kind |

<a id="section-4-2"></a>

### 4.2 Transitions

| From                                            | To          | Trigger                                                                                                 | Guard or effect                                                              |
| ----------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| (none)                                          | `starting`  | A message that starts a turn waits, and no turn runs for the agent                                      | Fewer than 4 turns run in the install                                        |
| `starting`                                      | `refused`   | `turn/start` fails `agent.budget`, `agent.frozen`, `agent.archived`, `agent.not_found` or `quota.turns` | Sections 8.3 and 9 say what waits                                            |
| `starting`                                      | `streaming` | The engine started the turn; the context is built (section 7)                                           | Compaction runs here when needed                                             |
| `streaming`                                     | `streaming` | A failure that section 8.2 retries or falls back; or merge point 3                                      | Within the attempts of section 8.2 and the limits of section 9               |
| `streaming`                                     | `tools`     | The response holds tool calls                                                                           | The calls are validated first (section 5.2), a listed model's repaired (5.6) |
| `streaming`                                     | `ending`    | The response has no tool call and no message waits to merge; or a failure with no next step             | Outcome `ok`, or `failed`                                                    |
| `tools`                                         | `committed` | A propose call's body starts                                                                            | The committed mark is stored first (section 6.1)                             |
| `tools`                                         | `streaming` | The batch ended                                                                                         | Budget left, under the call caps, no loop found, no `ask_owner` in the batch |
| `tools`                                         | `ending`    | The batch ended, and `ask_owner` ran, the budget is spent, a cap was reached or a loop found            | Outcome `ok`, `budget` or `loop` (section 9)                                 |
| `committed`                                     | `ending`    | The batch ended                                                                                         | Outcome `ok`                                                                 |
| `starting`, `streaming`, `tools` or `committed` | `ending`    | `inbox/stop`, `inbox/clear`, the turn's 10 minutes, the runtime's `stop`                                | Outcome `stopped`, or `failed` for the time limit (section 4.4)              |
| `ending`                                        | `ended`     | `turn/end` answered                                                                                     | The engine's running turn for the agent clears                               |

<a id="section-4-3"></a>

### 4.3 The turn with the engine

The operations are in [spec 1, section 7.7](protocol.md#section-7-7).

1. `turn/start` `{ agent, session, turn, messages, outsideContent }`: the runtime names the
   messages the turn takes and whether its context already holds outside content (section 5.4).
   The engine checks the budget and the agent, records the agent's running turn in memory, pushes
   `chat/turnStarted`, and answers `budgetLeftMicros`.
2. `turn/mark` `{ agent, turn }`: the turn now holds outside content. The mark never clears. The
   runtime waits for the answer before its next model call.
3. `turn/say`, `turn/status`: the agent's text, edited in place until `final`, and its status
   line, onto the `chat:<agt>` topic. While a model call of the turn streams, its text so far goes
   as a draft, `final: false`, at most every 250 ms, the newest replacing one not yet sent
   ([decision 0371](../DECISIONS.md#d0371)). A summary or a vision model's call sends none.
4. `turn/progress` `{ agent, turn, progressKey, values? }`: as each tool call of the turn starts,
   its line of spec 4, section 8.4, after the draft written before it; asking the owner and the
   first chat's end send none. Drafts and progress lines go one at a time, in order, each given up
   after 5 seconds or a failure, so they never hold the turn; nothing keeps them. They settle
   before the final text, so no draft follows it.
5. `turn/reasoning` `{ agent, turn, text, final }`: while a model call of the turn's own chain
   streams, its reasoning so far, at most every 250 ms, in the same line of sends as the drafts;
   once the call answered, its whole reasoning with `final: true`, before its tools run or its
   final text goes. Each holds at most its first 50,000 characters
   ([decision 0377](../DECISIONS.md#d0377)).
6. `usage/record` after each model call (section 8.3).
7. `turn/end` `{ agent, turn, outcome, failedTool? }`: the engine clears the running turn and
   pushes `chat/turnEnded`. `failedTool` names the tool whose last call ran and failed, with no
   later success of it ([decision 0394](../DECISIONS.md#d0394)). The engine also ends a running
   turn `failed` when the runtime exits, when the agent's next `turn/start` arrives, before that
   turn's `chat/turnStarted`, and one minute past the turn's limit of 10 minutes after its
   `turn/start`: it pushes the status line `turn.failed.lapsed`, then `chat/turnEnded`. Both sides
   read the limit, `maxTurnMs` of `@binference/protocol` ([decision 0442](../DECISIONS.md#d0442)).

**A call the engine refused.** A call refused `protocol.busy` or `engine.starting` never ran: the
runtime sends it again, at most 5 attempts, with waits under 250 ms doubling to 2 seconds, at most
3.75 seconds of waits in all. A call the runtime's own client refused `client.busy`, with 60 calls
waiting for an answer, never ran either: it waits for one of the link's calls to settle and goes
again, for as long as its own time allows, such as an end write's 10 seconds, and no such wait
counts as an attempt. This holds for `turn/start`, `turn/mark`, `turn/say` with `final: true`,
`turn/status`, `usage/record`, `turn/end`, `inbox/list`, `inbox/take`, the wake-ups
`helper/ended`, `goal/continue`, `image/made` and `media/made`, `goal/show`, `inbox/readImage`,
and every read of a tool or of a turn's context, an operation of the `read` scope that is no
write. At most 40 of those reads run at once on the link, and the rest wait their turn in the
runtime, so the turns' own calls, usage records and wake-ups always find room among the client's 60. A write keeps one key across its attempts: `<turn>.say` for the final text, `<turn>.end` for
the end and `<turn>.usage.<n>` for each usage record, so a resend after one of these refusals never
runs a call twice. Drafts, progress lines, reasoning, proposals and a tool's calls other than reads
are not sent again, and no call is sent again after any other failure. The usage record of a model
call a halt cut, such as the turn's 10 minutes, waits at most an end write's 10 seconds, so the
turn ends before the engine's minute is up ([decision 0442](../DECISIONS.md#d0442)).

**The mark in the engine.** A proposal from the agent runtime takes the mark of its agent's
running turn: `intent/propose`, `order/create`, `alert/create` and `schedule/create` called with the
token the engine made at the runtime's current start. With no running turn, or with any other
token holding `agent`, the call counts as outside content, so no client can clear the mark. The
engine also marks an agent's running turn when a `chat/post` with images arrives for it, since the
message may join it. The mark is stored with the intent (`intents.outside_content`), the order, the
alert and the schedule, so the card warns ([rule 13](../ARCHITECTURE.md#rule-13)), the auto test
refuses it ([spec 6, section 5](intent-states.md#section-5)), and a wake-up from that alert or
schedule starts its turn marked.

<a id="section-4-4"></a>

### 4.4 Ending a turn

- **The final text** is the text of the turn's last model response, sent with `turn/say` and
  `final: true`. A committed turn's final text is the text of the response that proposed; the card
  speaks for the proposal. The model's reasoning stays in the transcript and is never part of
  the final text; it reaches a surface only through `turn/reasoning`, which each surface shows as
  its owner chose.
- **Stop.** `inbox/stop` aborts the running model call and every tool call that can stop. A propose
  call already sent finishes, up to 5 seconds. Calls not started get "not run: the owner stopped
  the agent". The turn ends `stopped`, and the messages that waited before the stop are dropped.
  Stopping never cancels an intent: the owner cancels a proposal on its card. A stopped turn whose
  proposal the engine took says its card is still open ([decision 0173](../DECISIONS.md#d0173)).
- **Freeze.** A freeze of the agent or the install sends `inbox/stop` with `reason: freeze` to
  each agent it froze that is not archived, whether a turn runs or not, so its helpers stop. While
  frozen, owner messages and settle messages still start turns, and proposals end
  `rejected_policy` with `frozen`. `turn/start` refuses a turn that only a schedule or an alert
  starts with `agent.frozen`, and the runtime skips those messages.
- **Time limit.** A turn ends 10 minutes after `turn/start`, as a stop does, with outcome `failed`.
- **Status lines.** A turn that ends `stopped`, `failed`, `budget` or `loop` tells the owner why in
  one status line, and so does a committed turn: its proposal waits for the owner, and more may
  follow (section 12).

<a id="section-5"></a>

## 5. Tools

<a id="section-5-1"></a>

### 5.1 Kinds

Each tool has one kind, which the loop reads; nothing else in the loop depends on a tool's name.

| Kind      | What it does                                                                                | How it runs                                 | Commits the turn |
| --------- | ------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------- |
| `read`    | Reads; changes nothing outside the runtime                                                  | In parallel with other reads that allow it  | No               |
| `propose` | Creates an intent or an auto order in the engine, which opens a card                        | Alone, in order; one per turn (section 6.2) | Yes              |
| `control` | Changes something without moving money or opening a card                                    | In order                                    | No               |
| `machine` | Runs a command, changes a file, drives the browser or calls an API from the owner's machine | In order, with its own time limits          | No               |

| Kind      | Tools ([ARCHITECTURE.md section 6](../ARCHITECTURE.md#section-6))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read`    | `token_search`, `addresses`, `wallets`, `portfolio`, `token_info`, `token_risk`, `quote`, `market_scan`, `chart`, `wallet_activity`, `staking_options`, `bridge_quote`, `tx_status`, `intents`, `orders`, `schedule_list`, `cex_*`, `search_web`, `search_x`, `read_page`, `settings_read` ([decision 0393](../DECISIONS.md#d0393)), `look_at_image` ([decision 0385](../DECISIONS.md#d0385)), `look_at_screen` ([decision 0406](../DECISIONS.md#d0406), only when the owner asks; never for helpers), `read_pdf` ([decision 0402](../DECISIONS.md#d0402)), `file_read` ([decision 0386](../DECISIONS.md#d0386)), `notes_search`, `notes_get`, `open_skill`, `launchpads`, `helper_list`, `helper_read` ([decision 0403](../DECISIONS.md#d0403)), `goal_read` ([decision 0407](../DECISIONS.md#d0407)), `agent_status` ([decision 0404](../DECISIONS.md#d0404), in the agent's own turns it also sets the chat's model), on Cloud the tools of listed MCP servers, `mcp-<name>-<tool>` ([decision 0428](../DECISIONS.md#d0428), section 5.5)                                                                                                                                                                                                                           |
| `propose` | `swap`, `buy`, `sell`, `send`, `approval_revoke`, `order_create`, `stake`, `unstake`, `claim`, `bridge`, `settings_change` ([decision 0393](../DECISIONS.md#d0393))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `control` | `order_cancel` (braking), `alert_create`, `schedule_create`, `schedule_cancel`, `notes_write`, `notes_forget` ([decision 0384](../DECISIONS.md#d0384)), `ask_owner`, `workspace_write`, `first_chat_end` ([decision 0242](../DECISIONS.md#d0242)), `launch_draft` ([decision 0285](../DECISIONS.md#d0285)), `deposit_address` ([decision 0380](../DECISIONS.md#d0380)), `show_chart` ([decision 0387](../DECISIONS.md#d0387)), `make_image` ([decision 0392](../DECISIONS.md#d0392), its images arrive in a later turn), `make_video` ([decision 0405](../DECISIONS.md#d0405), its video arrives in a later turn), `speak` ([decision 0405](../DECISIONS.md#d0405), only when the owner asks for voice), `show_images` ([decision 0399](../DECISIONS.md#d0399), images already on the machine), `send_files` ([decision 0400](../DECISIONS.md#d0400), files as documents), `credentials` ([decision 0388](../DECISIONS.md#d0388), its request ends the turn), `helper_start`, `helper_send`, `helper_stop` ([decision 0403](../DECISIONS.md#d0403), a helper's result arrives in a later turn), `goal_set`, `goal_update`, `progress_note` ([decision 0407](../DECISIONS.md#d0407)), `skill_proposal` ([decision 0408](../DECISIONS.md#d0408), never in a marked turn) |
| `machine` | `shell`, `shell_job` ([decision 0378](../DECISIONS.md#d0378)), `browse` ([decision 0401](../DECISIONS.md#d0401), binference's own browser), `file_write`, `file_edit`, `file_patch` ([decision 0386](../DECISIONS.md#d0386)), `http_request` ([decision 0411](../DECISIONS.md#d0411), an API call with the owner's stored credentials; never for helpers)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

`wallet_activity` reads only a wallet the agent tracks, the leader of one of its copy orders or the
account of one of its wallet alerts. For the agent's own wallets the engine answers
`wallet.not_found`, and the tool tells the model to read them with `portfolio` and `tx_status`
([decision 0259](../DECISIONS.md#d0259)).

`intents` lists the agent's own intents changed since a time through `intent/list`, a page at a
time: each one's id, kind, state, times, card and the terms it was proposed with, and the reason an
ended one stored. It shows no asset or validator name and no card line, only what binference wrote
or the agent proposed, so it marks nothing. It is the read after a proposal whose outcome is
unknown ([decision 0437](../DECISIONS.md#d0437)).

The tools of the enabled community plugins are reads too, named `<id>__<tool>`, the plugin's id
with its hyphens as underscores. The settings name them (`plugins`), and the engine sends new
settings whenever a plugin is added, updated, turned on or off, or removed, so a turn takes the
tools of the plugins on as it starts. Each calls `plugin/call`, and the engine refuses a call to a
plugin turned off since ([decision 0349](../DECISIONS.md#d0349)).

The tools of the listed MCP servers an agent has on are reads too, named `mcp-<name>-<tool>`; the
runtime calls their servers itself, and the engine never does (section 5.5).

`addresses` reads the agent's address book (`address/list`), so a `send` or a `bridge` names a
saved address by its entry id. The owner saved each address and wrote each label with the owner
key, so its answer is never outside content. `.bnb` names go to `send` as the owner wrote them,
and the engine reads them; no tool resolves a name for the model.

`deposit_address` shows the owner where to send funds: the engine pushes each wallet the agent runs
from, its address read from custody, and the owner's chat shows it with its QR code
(`turn/deposit`, [decision 0380](../DECISIONS.md#d0380)). The model names no wallet and writes no
address; the tool answers the addresses the engine showed, which a proposal may take as the
engine's own facts.

`agent_status` answers the agent's own state in one result: its name, mode, freeze and approval
mode, the models in force, today's model spend against the daily budget and when it resets, this
session's start, turns, current model, context estimate and outside mark, the helpers, the version
and the time in the owner's timezone. In the agent's own turns its `model` sets the session's chat
model, `<provider>/<model>` of a configured provider, or clears it with `default`; it writes no
setting and opens no card, and the daily model budget still caps the spend. A helper's turn gets
the tool with no arguments, about its own session ([decision 0404](../DECISIONS.md#d0404)).

`wallets` reads the agent's own wallets (`wallet/list`) with its mode (`agent/get`): each wallet's
role (`agent`, `launch` or `bridge`), its chain's name, its address as the chain writes it and as a
CAIP-10 account, and no balance, which `portfolio` reads. An archived wallet is left out. The
engine holds these wallets for the agent, so its answer is never outside content.

**Helpers** ([decision 0403](../DECISIONS.md#d0403)). `helper_start` starts a helper: a session of
the agent's own in `agent.sqlite` (`helpers`), run through the turn loop in its own line of work,
never through the chat queue, so it never holds up the owner's chat. Its context holds
binference's helper instructions and its task as its first message, no history and no workspace
files. Its tool box holds the agent's tools that declare a helper may call them: by default the
reads and machine tools, never a propose or control tool, `schedule_list` or a helper tool, so a
helper proposes nothing, asks the owner nothing and starts no helper. Its turns never call
`turn/start`, `turn/say`, `turn/status` or `turn/end`, so the engine's running turn stays the
agent's own and no surface shows a helper's chat; each model call's usage is recorded with
`usage/record` under the helper's turn, against the agent's budget. At most 4 of an agent's helpers
run at once; a run has 10 minutes, or the 1 to 30 the agent asks; a start or follow-up is refused
once the engine last answered the agent's budget as spent, and for a model whose provider
`models.providers` lacks. When a run ends on its own, the runtime sends `helper/ended` with its
report, and the engine stores it as an `inbox/message` that starts the agent's next turn, with
`outsideContent` once any run of the helper read outside content. `helper_send` starts another run
with a follow-up, after the current one for a helper that runs; `helper_stop` stops one; `chat/stop`,
a freeze and `chat/clear` stop the agent's helpers with no message. A helper still running when the
runtime stops ends `stopped` at its next start, and its agent hears it in one message.

**Goals** ([decision 0407](../DECISIONS.md#d0407)). A chat keeps at most one goal and one
progress note in `agent.sqlite` (`goals`, `progress_notes`). `goal_set` sets the goal on the
owner's explicit request, refused while one exists and in a turn whose context holds outside
content; the owner sets one with `goal/set`. While it is `active`, after each turn of the chat the
runtime counts the turn on it and asks for the next goal turn with `goal/continue` once the chat
rests: no turn of the agent runs and no message waits. The engine stores binference's words as an
`inbox/message` with `goalTurn`, marked when the turn before ended marked, and refuses a frozen
agent. Goal words taken with another message are dropped, so the owner's message goes first, and
they never join a running turn. Each model call's live facts name the goal. The goal pauses for the
day's budget, its own budget (the spend of the chat's turns since it was set), 50 goal turns, or 3
goal turns in a row that called no tool, ended with a failed tool, failed or looped; a goal turn
that called no tool waits a minute before the next. `goal_update` marks it `complete` or `blocked`
with a note; the owner pauses, resumes and clears it with `goal/change`, `chat/stop` pauses it, and
`chat/clear` forgets the goal and the note of the chat it closes. `progress_note` replaces the note
whole, a new one only with two steps or more. Each change goes to every surface with `goal/show` as
a `chat/goal` push. Helpers get none of these tools.

**Skill proposals** ([decision 0408](../DECISIONS.md#d0408)). `skill_proposal` writes a new skill
or a change to one of the agent's workspace skills as a proposal the owner applies or rejects; it
never applies one. Its actions are `create`, `update`, `patch`, `read`, `revise`, `list` and
`inspect`. `update` and `patch` name the revision `read` gave, and
`create`, `update`, `patch` and `revise` are refused in a turn whose context holds outside
content, by the tool and by the engine. Helpers do not get it. A workspace skill loads only while
the owner accepted its files as they are; one added or changed since is listed as waiting and is
not opened.

`shell` asks the owner first when `shell.ask` says so ([decision 0409](../DECISIONS.md#d0409)):
its call answers that a shell request waits and names the job the command will run as, and ends
the turn; the owner's answer, or `shell.onNoAnswer` after 10 minutes, starts the next turn with
what happened. `shell_job stop` on a job that waits withdraws its request. A command left running
as a job starts the agent's next turn when it ends, as a message from binference marked as outside
content, so the tool's text tells the model to end its turn instead of polling it.

<a id="section-5-2"></a>

### 5.2 Declaring and checking a call

- A tool declares its name, kind, description, a zod schema for its arguments, whether its results
  are outside content (section 5.4), and, for a read, whether it may run in parallel. The model sees
  `z.toJSONSchema(schema)`.
- Arguments are parsed with a JSON parser that keeps integers above 2^53 as their exact decimal
  strings, then checked with `safeParse` and no coercion. Money is a decimal string of base units,
  parsed to `bigint`.
- A call that fails the check, or names no known tool, does not run: its result is the error with
  the schema's issues, so the model can correct it. A refused call never commits the turn. A
  listed model's call may be repaired first, and a repaired call that is not a read is held, never
  run (section 5.6).
- The runtime fills the agent and the wallet; the model gives the terms and its reason, shown on the
  card as "agent says". A wallet outside the agent's own is refused
  ([decision 0176](../DECISIONS.md#d0176)).
- `quote`, `bridge_quote`, `swap`, `buy`, `sell`, `send` and `bridge` take, in a field that names a
  token, its asset id or the symbol of a token binference verifies on the agent's chain. The
  runtime finds it with `asset/search` on the chains of the agent's wallets and calls the engine
  with its asset id only when exactly one verified token has that symbol, in any case; otherwise
  the call fails before the engine with words that point to `token_search`. An unlisted token
  never resolves by symbol ([decision 0471](../DECISIONS.md#d0471)).
- A tool that shows the owner something in the chat, such as a deposit address, a question or a
  launch draft, also names what it showed. The turn keeps those texts, at most 200, and its drafts
  and final text leave out each paragraph that repeats one: both lowercase, without pictographs or
  Markdown marks and with runs of space as one, one holds the other and the shorter is at least
  half of the longer; a text under 10 characters never counts. A final text that only repeats is
  not said ([decision 0381](../DECISIONS.md#d0381)).
- A result is text for the model, cut to 12,000 characters with a line saying how much was cut.
  A tool's error is a result too, never a turn failure.
- A read or control call times out after 60 seconds and returns its timeout as its result. A
  `machine` call has its own limits: the command's timeout, its wait before it is left running,
  and a shell request, which ends the turn instead of waiting for the owner. A
  propose call waits up to 30 seconds for the engine; without an answer its outcome is unknown, and
  it is never sent again (section 6.1).

<a id="section-5-3"></a>

### 5.3 Tool batches

- A batch whose calls are all reads that allow parallel runs runs them together. Any other batch
  runs its calls one at a time, in the order the model gave them. A batch with a propose call is
  always ordered.
- Each call is written to the transcript before it runs, and its result after. A call that never
  ran still gets a result, so the transcript stays valid for every provider: "not run" with the
  reason (a merge, a stop, a cap, a held-back proposal, a restart). An argument its tool hides,
  `read_pdf`'s `password`, is written as `(hidden)`, in the call and in the response's replay
  alike ([decision 0402](../DECISIONS.md#d0402)).
- An abort lets a running call finish or stop as it can, and gives every call not started its "not
  run" result. A turn abort never reaches an intent.

<a id="section-5-4"></a>

### 5.4 Outside content

- **What is outside content:** text a third party controls. Web pages and search results, X
  posts, images, launch data, a note labelled `untrusted`, the text of an installed third-party
  skill, the name, symbol or description of a token the registry does not list, and a staking
  validator's name, which its operator chose.
- **Which results hold it:** `search_web`, `search_x` and `read_page` always do; `market_scan`,
  `chart` and `wallet_activity` do when they answer data, since prices and trades are what markets
  and other wallets did ([decision 0257](../DECISIONS.md#d0257)); `token_info` does for an unlisted
  token; `notes_search` does when it returns an `untrusted` note,
  `schedule_list` when it lists a marked schedule ([decision 0247](../DECISIONS.md#d0247)),
  `open_skill` when it reads an installed skill, a community plugin's tool always, `staking_options` when it lists a validator, and
  `tx_status` when it reads a staking move, which names its validator
  ([decision 0327](../DECISIONS.md#d0327)), `shell` and `shell_job` whenever they carry a
  command's output ([decision 0378](../DECISIONS.md#d0378)), `browse` always
  ([decision 0401](../DECISIONS.md#d0401)), `read_pdf` always
  ([decision 0402](../DECISIONS.md#d0402)), `look_at_screen` always
  ([decision 0406](../DECISIONS.md#d0406)), `http_request` whenever the site answered
  ([decision 0411](../DECISIONS.md#d0411)), a listed MCP server's tool always
  ([decision 0428](../DECISIONS.md#d0428)), and `helper_read` when any run of the helper read
  outside content ([decision 0403](../DECISIONS.md#d0403)). Every
  other tool shows an unlisted token by its address and the words "unlisted token", so its result
  stays clean.
- **The turn's mark** is set when the model's context holds outside content: at `turn/start`, when
  any event in the kept history or the summary is marked, a message the turn takes has images or
  carries `outsideContent`, or the turn offers a community plugin's tools, whose words may reach it
  at any call ([decision 0350](../DECISIONS.md#d0350)), or a listed MCP server's tools
  ([decision 0428](../DECISIONS.md#d0428)); during the turn, when a tool result or a joining message is outside
  content. Each such transcript event is stored with `outside` set, and a summary made from a
  marked event is marked.
- So the mark lasts as long as the session holds the content: until the owner clears the session
  (`/clear`). A turn that never saw outside content in its context proposes without the mark.
- A note written in a marked turn is stored `untrusted`, the label the engine sets, and no propose
  tool takes an address that only a note holds ([rule 10](../ARCHITECTURE.md#rule-10),
  [decision 0206](../DECISIONS.md#d0206)).

<a id="section-5-5"></a>

### 5.5 Listed MCP servers

On bInference Cloud an agent may call outside MCP servers that bInference reviewed and lists
(decisions [0428](../DECISIONS.md#d0428), [0429](../DECISIONS.md#d0429) and
[0430](../DECISIONS.md#d0430)). The self-hosted composition root passes no listing, so a
self-hosted agent gets none of these tools.

- **Listings.** The composition root reads them from `ListedMcpSource`, a port of this package
  with an in-memory fake in `@binference/runtime/testing`. It checks each with the listing schema,
  leaves out one that fails (`runtime.listing_refused`), and sends the rest as the settings'
  `listedMcp`, each with the agents that have it on, each agent once: at most 64 listings, 4 per
  agent, each at most 64 KiB as JSON and all of them at most 512 KiB, those past it left out in
  listing id order. It reads the set with the runtime's own schema before it sends it. A listing
  holds its id (`mls_`), version, name, title, endpoint, the MCP revision the review tested, its
  time and size caps, and 1 to 8 read tools. Each tool has its name on the server, the name
  binference gives it, the reviewed description, the input and output schemas binference checks,
  and the digest of the definition the review read from the server.
- **Tools.** Each reaches the model as a `read` that may run beside other reads, named
  `mcp-<name>-<tool>`, which no built-in or plugin tool's name can be, with the listing's input
  schema and its description led by "From the listed MCP server <title>:". A listing that names a
  tool like a built-in tool is refused whole. Helpers get their agent's listed tools too.
- **The mark.** Every result is outside content. While an agent has a listed server on, every turn
  and every helper run of it starts marked, and the engine marks the turn at `turn/start` itself
  (`listedMcpOn`), so auto mode asks for every proposal; the approval views say so with
  `listedMcpOn: true` beside `autoAsks`.
- **Arguments.** Exactly what the listing's input schema takes, every string and list in it
  bounded, at most 8 KiB as JSON. Arguments that hold, in any string or a list's strings read
  together, a recovery phrase of the BIP-39 list, a private key block, a binference key, a bot
  token or an owner key code are refused unsent. The runtime adds nothing of the agent's.
- **The connection.** The official SDK's client in `src/listed-mcp/`, over Streamable HTTP, with
  no capability advertised: one connection per agent and listing, opened at the first call, closed
  after 5 minutes without one, at a new version of the listing, at its revocation and at stop. Its
  fetch is the runtime's outbound HTTP: public addresses only, by the proxy route in force, to the
  listing's URL alone, `POST` only, no redirect followed, no cookie. A `GET` is answered `405`
  without a request, a `POST` that names no method, a reply to the server, `202` without one, and a
  `DELETE` ends a session. Each answer is read whole within the listing's size cap, at most 1 MiB,
  and refused before the SDK parses it past 64 levels of nesting or when it carries a request of
  the server's. A connection has 10 seconds, a call the listing's time, at most 20 seconds, and
  each request a deadline of its own; at most 8 requests of a connection are in flight. The
  handshake offers the listing's revision alone, and the SDK refuses every request the server's
  capabilities do not offer, so a server that settles on another revision or offers no tools
  answers `bad_answer`. The runtime's entry sends every console method that writes to standard
  output to standard error first, so no library writes to the control pipe.
- **The live list.** At each connection the client reads `tools/list` a page at a time by its
  cursor, at most 4 pages, and never from a cache; a listed tool not seen in them is missing. A tool whose definition's digest changed, that went missing, or that the server
  says writes is off until the listing's version changes. A live tool the listing does not name is
  never offered.
- **Answers.** The `structuredContent`, checked with the listing's output schema, when the listing
  has one; else the text blocks. Other blocks are left out with a line naming their type, and no
  link is opened. `isError` gives the server's text as the tool's error. The result is cut at
  12,000 characters (section 5.2).
- **Failures.** A call that gets no good answer answers its reason, `unreachable`, `timed_out`,
  `too_large`, `bad_answer`, `refused`, `rate_limited`, `busy`, `resting`, `revoked`,
  `listing_changed` or `tool_off`, and the turn goes on. Three failures in a row the server caused,
  one for each try at a connection and each request, rest the agent's listing for 30 seconds, the
  wait doubling up to 10 minutes, and a `429` for its `Retry-After`; its tools answer `resting`
  meanwhile without a request, and a good answer ends the rest. A call the turn's own stop ended
  counts nothing. A listing the settings in force no longer name answers `revoked`; a call from a
  turn that started on another version of its listing answers `listing_changed`. Each change of state goes to the `health` line, and the engine logs it with ids only;
  no argument, answer or word of a server reaches a log.

<a id="section-5-6"></a>

### 5.6 Repairing a call

A model that `models.repairToolCalls` lists ([spec 2, section 6.3](config.md#section-6-3)) gets
its malformed calls repaired in form, never in meaning
([decision 0447](../DECISIONS.md#d0447)). Any model of any provider kind may be listed; none is by
default. A response is repaired only when the model that wrote it is listed, whatever its place in
the chain, in the agent's own turns and its helpers'.

- **When.** A call the tool box refused for its name, for arguments that are not JSON, or for its
  schema, in a response that did not stop at its output limit
  ([decision 0171](../DECISIONS.md#d0171)). A call that passes as written is never touched, and
  nothing else is repaired.
- **One pass.** The steps below run once, in this order, and give one candidate or none. The
  candidate goes through the tool box again: the same parser, limits, schema and address check
  (section 5.4) as any call. Nothing is tried a second way. Brackets nested past 64 levels, in the
  text as written or once it is out of its fence or JSON string, end the repair before any step
  walks them ([decision 0417](../DECISIONS.md#d0417)), and a candidate longer than 65,536
  characters is no repair.
- **Form steps**, on a call of any kind:
  - `fence`: arguments in one code fence whose first line is empty or a label of letters alone,
    such as `json`, give what is inside it; a fence opened any other way ends the repair;
  - `string_object`: arguments written as a JSON string that holds one object give that object;
  - `words_around`: text of at most 64 characters before or after the arguments, made only of
    letters, spaces and `.`, `:`, `_`, `-`, `/`, `<` or `>`, gives the one JSON object between,
    when there is exactly one; text with a digit, a quote, a brace or a square bracket ends the
    repair;
  - `single_quotes`: each string in single quotes is written in double quotes, its characters
    unchanged; an escape JSON lacks, other than `\'`, ends the repair;
  - `trailing_comma`: a comma before a closing brace or bracket goes;
  - `closed`: objects and lists left open when the text ends right after a string, `true`,
    `false`, `null` or a closed bracket are closed; text that ends inside a string, after a key, a
    colon, a comma or an opening bracket, or on a number, which may be cut short, ends the repair;
  - `name_case`, `name_prefix`: a name in another case, or behind one of `functions`, `function`,
    `tools`, `tool` or `default_api` joined by `.`, `/` or `:`, gives the one declared tool it
    names, when exactly one fits.
- **Value steps**, on a `read` call only, for a field of an object under no `anyOf`, `oneOf` or
  `allOf` in the tool's JSON Schema:
  - `integer_string`: a string of plain digits where the schema asks for an integer gives that
    integer, when it is below 2^53;
  - `null_optional`: `null` for a field the schema does not require and that takes no `null` leaves
    the field out.
- **Never repaired:** a string's content; a number where the schema asks for a string, so no
  amount, address, asset or id changes form; a required field the model left out; a field the
  schema does not name, which is neither dropped nor renamed; a name that fits no declared tool, or
  two; a call written in the response's text; a call refused for its size, its depth, a key written
  twice, a key `__proto__`, `constructor` or `prototype`, an integer past 2^53 or an address only a
  note holds.
- **A read runs** with the repaired arguments, as any call does: beside other reads when its tool
  allows, under its time limits and the loop guard, which compares the repaired arguments. A
  plugin's or a listed MCP server's tool declared `read` is a read here too. Its result starts with
  the line "binference fixed the form of this call before it ran (`<steps>`). Write plain JSON
  arguments with nothing around them.", and a read of outside content marks the turn as any such
  read does (section 5.4).
- **Every other call is held.** A `propose`, `control` or `machine` call never runs and never
  reaches the engine or its tool, since a wrong reading of a command, a file write or a request can
  change things that cannot be undone. Its result is an error that never ran: "not run: binference
  fixed the form of this call before reading it (`<steps>`), and only a call that reads runs
  repaired. Nothing was sent or run. If this is the call you meant, send it again exactly as below,
  with plain JSON arguments and nothing around them; if not, write the call you meant.", then the
  tool's name and the arguments as binference read them, as one line of JSON, the whole cut at
  12,000 characters as any result is (section 5.2). The turn does not commit, and the next model call
  follows. A call sent again in valid form is a new call, checked as written and never compared
  with the held one. A held call never counts as a held-back proposal (section 6.2), and an
  `ask_owner` beside it still runs, since no card asks the owner.
- **A refused candidate.** A candidate the tool box refuses gets that refusal after the line
  "binference fixed the form of this call (`<steps>`), and the call it read is refused:", and never
  runs.
- **The hold limit.** A turn holds at most 3 calls. A held call counts when its batch records it
  as held: one past the turn's 25 tool calls, or one a merge keeps from running, gets that result
  and counts nothing. The next call to hold is refused and recorded as the model wrote it, and the
  turn ends after that batch: with outcome `loop` and the status line `turn.unreadableCalls`
  (spec 4, section 8.1); as a committed turn ends, when the batch proposed; and as a question ends
  it, with that status line, when the batch asked the owner. Repairs of reads have no limit of
  their own: the turn's 25 tool calls bound them.
- **The record.** The `tool_call` event keeps the name and the arguments as the model wrote them;
  a repaired call's event adds `repair`, with the name and the arguments as binference read them
  and the steps. The conversation the model reads, in the turn and after a reload, carries a
  repaired call by its repaired name and arguments, and so do a summary's lines; a refused call goes
  back as for any model. A provider's kept replay, such as the Messages kind's (section 8.1),
  carries it so too, except a call that a thinking block follows in the same response: that
  block's signature binds the call as the model wrote it, so it goes back as written there. Its
  result, its progress line and the result a restart gives it name the repaired tool. A repair
  adds no new content and never sets or clears the turn's mark (section 5.4).

<a id="section-6"></a>

## 6. The committed turn and the proposal rule

<a id="section-6-1"></a>

### 6.1 The committed turn

- When a propose call's body starts, the runtime writes the call and the turn's committed mark in
  one `agent.sqlite` transaction, with the idempotency key it will send, and only then calls the
  engine. The mark only ever goes from unset to set.
- The call returns the intent or order id and the words "waiting for the owner's confirmation". It
  never waits for the tap.
- The batch finishes, and the turn ends. No model call follows, so no retry and no model fallback
  can follow either ([ARCHITECTURE.md section 16](../ARCHITECTURE.md#section-16)).
- A message that waits or arrives meanwhile starts a new turn, which is not committed.
- When the engine does not answer the propose call, or answers `protocol.outcome_unknown` for a key
  an engine that stopped left unfinished ([decision 0437](../DECISIONS.md#d0437)), its outcome is
  unknown: the result says so, the turn ends `failed`, and the call is never sent again. The
  result tells the model to list its intents with `intents` (`intent/list` with `changedSince`)
  from a few minutes before the call, and to propose the same thing anew only if none matches.

<a id="section-6-2"></a>

### 6.2 One proposal per turn

[Decision 0167](../DECISIONS.md#d0167):

- In the response that commits a turn, the first propose call runs. Every later propose call gets
  the result "not run: one proposal at a time; propose it again after the owner answers this one".
- Every read and control call of that response runs, in order, before and after the proposal.
- The runtime stores the number of held-back calls with the turn (`turns.held_back`), and the owner
  sees one status line: the agent has more to propose and will after this card.
- The engine does not change: it accepts proposals from MCP clients and the owner as before.

<a id="section-6-3"></a>

### 6.3 After a proposal

The settle message (section 3.3) starts the next turn, with the intent's or the order's view. The
agent reports what happened and, when the owner's request held more, proposes the next step from
fresh state: a stop-loss only after its buy filled, the second token's buy after the first's card
was answered.

<a id="section-6-4"></a>

### 6.4 Asking the owner

`ask_owner` is a control tool. It sends the question and its choices with `turn/ask` (spec 1 gains
it with the question buttons) and returns "asked; the answer comes as the owner's next message".
The turn ends after its batch with outcome `ok`, without another model call. The answer arrives as
`inbox/message` with `answer`, and starts the next turn once. A typed message in place of a button
is the answer too. A proposal wins over a question: in a batch with a propose call that passed its
check, every `ask_owner` call gets "not run: the card already asks the owner"
([decision 0173](../DECISIONS.md#d0173)).

<a id="section-6-5"></a>

### 6.5 Drafting a launch

The agent never launches a token: only the owner starts one ([decisions 0236](../DECISIONS.md#d0236)
and [0285](../DECISIONS.md#d0285)). `launch_draft` is a control tool. It sends the launch's terms
with `launch/draft` (spec 1, section 7.7) and returns "drafted; the owner sees every line in
Telegram and starts it with Start launch, within 10 minutes", and that on a launchpad that uploads,
Start makes the words and picture public at once. Its picture is `photo`, the nth photo the owner
sent the bot with the messages the turn took, in order (`tg:` names only, [decision
0286](../DECISIONS.md#d0286)); a `photo` the turn does not hold is refused before the engine. A
launchpad that takes a picture link takes no `photo`, and the link as its `link` setting. The tool
never commits the turn, and the turn goes on. `launchpads` reads `launchpad/list`: where each
launchpad takes a picture, and its settings.

<a id="section-7"></a>

## 7. Context

<a id="section-7-1"></a>

### 7.1 Layout

The context of a model call is data with three parts, never one string with a marker:

1. **The stable prefix**, the same bytes from call to call while nothing in it changes:
   1. binference's instructions for the agent, fixed per version, with how to write an answer in
      the Markdown every surface renders ([decision 0383](../DECISIONS.md#d0383)) and the owner's
      language;
   2. the workspace files in this order: `RULES.md`, `PERSONA.md`, `OWNER.md`, `STRATEGY.md`,
      `NOTES.md`, and `FIRST-CHAT.md` while it exists and the agent is in paper mode
      ([decision 0242](../DECISIONS.md#d0242)), whose questions never ride on an answer to the
      owner's request: the next one comes only after an answer to the one before or a greeting,
      and an owner who moves on ends them ([decision 0382](../DECISIONS.md#d0382));
   3. the skills index: each installed skill's name, description and location, by name, read
      from the engine with `skill/list` ([decision 0207](../DECISIONS.md#d0207)); the waiting
      workspace skills by name, and the agent's pending skill proposals and the five it decided
      last, read with `skillProposal/list` ([decision 0408](../DECISIONS.md#d0408));
   4. the tool declarations, by name.
2. **The history**: the session's latest summary, then every transcript event after it, in order.
3. **The volatile tail**: one context message after the history, built for each model call and
   never stored: the time in the owner's timezone, paper or live, frozen or not, the approval mode,
   the wallets and their USD balances with each token's asset id and decimals, at most 20, the
   owner's saved addresses by label, chain and entry id, at most 20
   ([decision 0469](../DECISIONS.md#d0469)),
   open orders, today's spend against the limits, the model budget left, and the send level. The
   runtime reads these from the engine at `turn/start` and again after a batch that called the
   engine to write.

A workspace file edited between turns applies at the next turn's first call. Each transport marks
the end of the prefix and the end of the history for providers that take explicit cache marks;
nothing after the history carries one.

<a id="section-7-2"></a>

### 7.2 Sizes

| Part                  | Most                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------- |
| One workspace file    | 12,000 characters; a longer one is cut with a line saying so, and `binference check` names it |
| All workspace files   | 40,000 characters                                                                             |
| The skills index      | 100 skills, then a line with the number left out                                              |
| One tool result       | 12,000 characters (section 5.2); `read_page` reads at most 2 MiB of a page                    |
| Images in one message | 4, each at most 5 MiB ([spec 1, section 7.7](protocol.md#section-7-7))                        |
| One listed MCP answer | The listing's cap, at most 1 MiB, read whole ([decision 0430](../DECISIONS.md#d0430))         |

<a id="section-7-3"></a>

### 7.3 Compaction

- **When.** Before a model call, when the estimated input with the output reserve passes 80% of the
  model's context window; and after a model call fails with the `context` class (section 8.2), after
  which the call is made once more. A committed turn makes no model call, so it never compacts.
- **What is kept.** The newest history up to 40% of the window, starting at a turn's start where it
  can, and always the running turn's own events. A cut never falls between a tool call and its
  result.
- **The summary.** The `fast` model summarizes the compacted range with the previous summary, in
  the session's language, in at most 16,000 characters. It keeps the owner's open questions, the
  intents and orders and their states, and what the owner asked the agent to remember.
- **The identifier rule.** Every intent id, order id, alert and schedule id, transaction hash and
  address in the compacted range must appear in the summary or stay in the kept range: ids and
  hashes exactly, addresses in any letter case. When one is missing, the runtime asks the `fast`
  model once more, naming what is missing. When one is still missing, nothing is written and the
  history stays whole; if the call still cannot fit, the turn ends `failed` and its status line
  asks the owner to clear the session.
- **Storage.** The summary is a `summary` event that names the range it covers, marked `outside`
  when any event of the range was. The transcript keeps every event for `chats.keepDays`;
  compaction only changes what the model sees.
- **Estimates.** A Han ideograph counts as 1.15 tokens and any other CJK character as one; other
  text counts one token per 4 characters, or one per number, word or symbol run when those are
  more ([decision 0203](../DECISIONS.md#d0203)); an image counts as 1,500 tokens. After each call, the provider's input count replaces the estimate
  for what that call held.
- **Cost.** The `fast` model's calls are recorded on the turn (section 8.3) and count against the
  budget.
- **Defaults.** The window, the summary model when no `fast` model is set, how the summary reaches
  the model and what the identifier rule reads follow [decision 0202](../DECISIONS.md#d0202).

<a id="section-8"></a>

## 8. Models and spend

<a id="section-8-1"></a>

### 8.1 Model calls

- Two transports: Chat Completions on the official `openai` client, for the `binference` and
  `openai` provider kinds, and Messages on the official `@anthropic-ai/sdk` client, for the
  `anthropic` kind ([spec 2, section 6.3](config.md#section-6-3)).
- Clients are built only in `runtime/src/providers/`, with every option set: the key and base URL
  from `settings`, no organization or project, retries 0, logging off, a timeout, and the runtime's
  own `fetch` with allowlisted headers ([ENGINEERING.md section 17](../ENGINEERING.md#section-17)).
- Each transport reduces its client's stream into one event list: text, reasoning, tool call start,
  delta and end, done, and error. A failure ends the stream as a classified error event; nothing
  throws. A Chat Completions stream's reasoning is its `reasoning_details` items of type
  `reasoning.text`, else the first of `reasoning_content`, `reasoning` and `reasoning_text` that
  holds text.
- Reasoning a model writes inside its text, in `<think>`, `<thinking>`, `<thought>`,
  `<reasoning>` or `<antthinking>` tags and their namespaced forms, any case, is moved out of the
  text into the response's reasoning, while the text streams and at its end; `<internal>` sections
  are dropped, a `final` tag goes and its words stay, and a tag inside a code block or a code span
  stays text. A draft never shows a tag or its words.
- Each call asks for at most 4,096 output tokens, because the gateway reserves them.
- Each Chat Completions call asks for `models.reasoningEffort`, `low` by default, as
  `reasoning_effort`, until the provider refuses it by name; that call goes once more without it
  ([decision 0470](../DECISIONS.md#d0470)). A Messages call asks for no effort.
- A call with no event for `models.idleTimeoutMs` (120 seconds) is aborted.
- Images go to `main` when it reads images; otherwise `models.vision` describes them, and `main`
  gets the description, which is outside content. A model reads images when `models.imageInput`
  names it, or when it is the vision model; never by its name
  ([decision 0227](../DECISIONS.md#d0227)). A turn reads its messages' images with
  `inbox/readImage` and checks them (section 7.2) before its first model call; a refusal ends the
  turn `failed` with a `turn.image.*` status line, and with no model that reads images and no
  vision model the line is `turn.image.noVision`. Each image goes before the text of its message.
  The bytes live in the runtime's memory for the turn that takes them; the transcript keeps the
  number of images and each description, never the bytes.
- A model the owner picked for the agent (`/ai`, `model/set`) is never swapped for another.
- A chat model, which the agent set with `agent_status` for the rest of its session
  (`sessions.model`, [decision 0404](../DECISIONS.md#d0404)), takes the main model's place in that
  session's turns, alone and never swapped, over the owner's pick. One whose provider
  `models.providers` no longer configures is ignored, and the turn runs on the configured chain.
- The model check (`checkModel`, [decision 0221](../DECISIONS.md#d0221)) builds the same clients
  for one small call that `binference init` and `binference check` make in the CLI's process: it
  proves a key, its credit, its model and its address, and names what went wrong. The image check
  (`checkModelImages`, [decision 0228](../DECISIONS.md#d0228)) makes the same call with one 1x1
  PNG in the API's own image format; init lists a model that passes in `models.imageInput`.

<a id="section-8-2"></a>

### 8.2 Failure classes

| Class       | What it covers                                                              | Same model again                                                                         | Next model of the role                                         |
| ----------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `transient` | 429, 500, 502, 503, 504, overloaded, a dropped connection, the idle timeout | Up to 2 times, after `Retry-After` or `Retry-After-Ms` (at most 60 s), else 1 s then 4 s | Yes, after the retries; the provider rests `models.cooldownMs` |
| `context`   | The request is over the model's context window                              | Once, after compaction                                                                   | No                                                             |
| `auth`      | 401, 403, a key the provider refuses                                        | No                                                                                       | Yes; `binference check` names the key                          |
| `billing`   | 402, the gateway key's spending limit                                       | No                                                                                       | Yes                                                            |
| `request`   | 400, 404 (no such model), 422, a tool declaration the provider refuses      | No                                                                                       | Yes                                                            |
| `refused`   | The provider stopped for its own safety rules                               | No                                                                                       | No; the turn ends with what the model wrote                    |
| `aborted`   | A stop, a clear, a freeze, the time limit, the runtime's `stop`             | No                                                                                       | No                                                             |

- Retries and fallbacks happen only in a turn that is not committed. An owner's picked model never
  falls back. A fallback lasts for the turn; the next turn starts again with the role's first model.
- One model call makes at most 4 attempts in all. Each attempt's usage is recorded.
- A retry or fallback sends the stored transcript again; a finished tool never runs twice.
- A failure with no next step ends the turn `failed`, and its status line names the class.

<a id="section-8-3"></a>

### 8.3 The budget

The engine holds each agent's daily model budget ([ARCHITECTURE.md section 26](../ARCHITECTURE.md#section-26)).

- **The day.** The budget runs from midnight to midnight in `owner.timezone`, 23 or 25 hours across
  a change of the clocks ([decision 0198](../DECISIONS.md#d0198)).
- **At the start.** `turn/start` fails `agent.budget` when nothing is left of today's budget, with
  `details.resumesAt`, the owner's next midnight. The engine sends `notice.budget` once that day,
  and the runtime sends the paused status line, `turn.budget` with `{ when }`, the resume time.
  Owner messages, settle messages and the resume report wait, and the runtime starts their turn at
  `resumesAt`; each owner message that comes meanwhile tries a start and gets the line again.
  Scheduled and alert turns are skipped: the runtime drops their messages with the reason `budget`.
- **After each call.** `usage/record` `{ agent, turn, model, inputTokens, outputTokens,
cachedTokens, usdMicros }` is sent after each attempt of a model call of every role, answered or
  failed, before the runtime acts on it or tries again, under the key `<turn>.usage.<n>` (`n`
  counts the turn's attempts from 1), and answers `budgetLeftMicros`, with `resumesAt` once it is 0.
  The engine charges an attempt once by its key, whatever token sends it again. The cost is the
  provider's own when it reports one (the gateway's `usage.cost`), else `models.prices`, else the
  built-in table, else 0, and `binference check` names a configured model with no price
  (`models.priced`). A price charges the cached price for tokens read from the cache, 1.25 times
  the input price for tokens written to it, and the input price for the rest, rounded up to the
  micro-dollar; a model with a long-prompt price charges it once the whole input passes its
  threshold. A failed attempt counts what its provider reported before it failed, else nothing
  ([decision 0191](../DECISIONS.md#d0191)).
- **Spent mid-turn.** When `budgetLeftMicros` is 0 or below, the batch of that response still runs,
  and no model call follows. The turn ends `budget` with the paused status line, or `ok` if it
  committed. The engine sends `notice.budget`, once that day.
- **No record, no call.** When `usage/record` fails, the turn makes no further model call and ends
  `failed`.

Orders, watchers and alerts never wait for the budget: they are code.

<a id="section-9"></a>

## 9. Limits and the loop guard

| Limit                                | Value                                                                          | When reached                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Tool calls in a turn                 | 25 (`models.maxToolCallsPerTurn`)                                              | Calls past the 25th get "not run: the turn reached its tool call limit"; the turn ends after the batch, `loop` |
| The loop guard                       | The same tool, arguments and result 3 times in a turn (`models.loopDetection`) | The turn ends after the batch, `loop`, and the owner gets `notice.loop`                                        |
| Model calls in a turn                | 40, compaction's included                                                      | The turn ends, `loop`                                                                                          |
| Turn time                            | 10 minutes from `turn/start`                                                   | The turn ends as a stop does, `failed`                                                                         |
| Turns running                        | 1 per agent, 4 in the install                                                  | The next turn waits                                                                                            |
| Helpers running                      | 4 per agent, beside its turns; a run has 10 minutes, or 1 to 30                | A fifth start is refused; a run ends `timed_out` at its time ([decision 0403](../DECISIONS.md#d0403))          |
| Goal turns                           | 50 per goal; a minute after one that called no tool                            | The goal pauses, `turn_limit`; the next goal turn waits ([decision 0407](../DECISIONS.md#d0407))               |
| Goal turns with no progress          | 3 in a row                                                                     | The goal pauses, `no_progress`                                                                                 |
| Messages one turn takes              | 20                                                                             | The rest wait for the next turn                                                                                |
| Untaken messages per agent (engine)  | 200                                                                            | `chat/post` fails `protocol.busy`                                                                              |
| Waiting messages per agent (runtime) | 200                                                                            | The runtime stops taking                                                                                       |
| Routed operations at once            | 8, then 64 waiting in the engine                                               | `protocol.busy`                                                                                                |
| Listed MCP calls at once             | 4 per agent and listing                                                        | The fifth answers `busy` ([decision 0428](../DECISIONS.md#d0428))                                              |
| Held calls                           | 3 in a turn, from a listed model (section 5.6)                                 | The next call a repair would hold is refused; the turn ends after its batch, `loop`                            |
| Turns a minute                       | The install's quota, `turnsPerMinute`; none on self-hosted                     | `turn/start` fails `quota.turns`; the turn waits until `resumesAt`, below                                      |

**A turn quota** ([decision 0431](../DECISIONS.md#d0431);
[spec 1, section 7.16](protocol.md#section-7-16)). When `turn/start` fails `quota.turns`, the
runtime keeps every message the turn took, wake-ups among them, sends the status line `turn.quota`
with `{ when }`, the time `details.resumesAt` names, and starts the turn then. A message that comes
meanwhile waits for that start. Unlike a spent budget, the wait drops no scheduled or alert turn,
since it ends within a minute.

The loop guard compares a call's tool name, the SHA-256 of its arguments as JSON with sorted keys,
and the SHA-256 of its result. Three equal triples anywhere in one turn trip it; the third call's
result is still stored. It counts the calls that ran, and its status line wins over the tool call
limit's in the same batch. The engine sends `notice.loop` when the runtime sends the loop guard's
status line (`turn.loop`) ([decision 0191](../DECISIONS.md#d0191)).

<a id="section-10"></a>

## 10. Routed operations

`chat/messages`, `notes/search`, `notes/list`, `notes/write` and `notes/delete` (marked R in
[spec 1, section 7](protocol.md#section-7)) read and write what only `agent.sqlite` holds.
`chat/messages` answers each transcript event with its role, except the words binference wrote in
the owner's place (section 3.3), which it answers with `role: system`, so no surface shows them as
the owner's ([decision 0443](../DECISIONS.md#d0443)).

1. The engine checks the caller's scopes, as for any operation.
2. It sends a `route` line with the operation, its parsed args and the origin it sets from the
   caller: `owner` for a client with `confirm` or `admin`; `agent` for the runtime, in a turn of
   the agent the call names whose context holds no outside content; `untrusted` for any other
   caller; `system` for the engine itself ([decision 0206](../DECISIONS.md#d0206)).
3. The runtime answers with `routeReply` within 10 seconds, or the call fails `engine.timeout`.
   While the runtime is down it fails `runtime.unavailable`.

A routed write is idempotent like any other: the engine stores its key and result as for its own
operations.

`chat/delete` ([decision 0415](../DECISIONS.md#d0415)) is answered by the engine, which routes
its runtime part as `chat/delete` with `{ agents }`, the agents it resolved, and `origin: owner`.
While the runtime is down the engine refuses it with `chat.needs_runtime` before anything changes.
The runtime takes it in line with the messages it received: it ends each agent's running turn as
`inbox/stop` does and waits for its end, stops the agent's helpers and waits for theirs, ends the
wait of its goal, and forgets its session, so nothing starts on it again. Then one store task under
the writer fence deletes the agents' sessions, turns, transcript events, queued messages, goals,
progress notes and helpers, and the runtime answers how many of each it deleted. A fenced task is
`runtime.unavailable`. A message of the agents that arrives meanwhile waits until the deletion
ended, then opens the new session it names.

<a id="section-11"></a>

## 11. What the runtime stores, and when

`agent.sqlite` holds `meta` (with the writer fence), `sessions`, `turns`, `chat_queue`,
`transcript_events`, `notes` and `notes_fts` ([spec 3, section 3](database.md#section-3)). Every
write checks the fence in its transaction. The order of writes is part of this spec:

1. A message is written to `chat_queue` before `inbox/take`.
2. A turn's row is written once `turn/start` answers, with the messages it took.
3. A tool call is written before it runs; a propose call with the committed mark, before the engine
   call. A repaired call is written as the model wrote it, with its repair (section 5.6).
4. A tool result is written when it returns, before the next call starts.
5. `usage/record` is answered before the runtime acts on the model's response.
6. The final text event is written before `turn/say` with `final: true`, and `turn/end` comes last.

The transcript is append-only: an update or delete of an event fails, except inside the one
write of a retention prune, a reset or a chat deletion ([spec 3, section 3](database.md#section-3)). Prompts and tool results
never reach the logs, which carry ids, counts, classes and times only.

<a id="section-12"></a>

## 12. Changes to the other specs

Made with this spec:

- **Spec 1.** `turn/start`, `turn/mark`, `inbox/list` and `inbox/take`; the push kinds
  `inbox/orderSettled`, `inbox/stop` and `inbox/clear`; the data of every `inbox` push (section
  3.3); what `chat/post`'s `turn` names; the error `agent.budget`; the id prefix `msg_`; how the
  engine reads the turn's mark (section 4.3).
- **Spec 3.** `agent_inbox` and `agents.chat_session_id` in the engine database; `outside_content`
  on `orders`, `alerts` and `schedules`; `chat_queue`, `turns.held_back` and
  `transcript_events.outside` in the agent database.
- **Spec 6, section 5.** The runtime the engine starts is a child process; the sentence on who may
  say a turn read no outside content names its token.

Made later, accepted by the owner on 2026-10-12:

- **Spec 1.** `turn/ask` and `chat/answer` with the question buttons
  ([section 7.7](protocol.md#section-7-7)), and `inbox/alertFired` with alert wake-ups
  ([section 8.4](protocol.md#section-8-4)).
- **Spec 3.** `questions` and `question_messages`
  ([section 2.7](database.md#section-2-7)).
- **Spec 4.** The chat status lines this spec uses, in both languages, for every way a turn ends
  ([section 8.1](cards-and-messages.md#section-8-1)); the agent's questions
  ([section 8.2](cards-and-messages.md#section-8-2)); and the first chat
  ([section 8.3](cards-and-messages.md#section-8-3)).

Made with decisions [0428](../DECISIONS.md#d0428) to [0430](../DECISIONS.md#d0430), accepted by the
tech lead on 2026-11-13:

- **Spec 1.** `listedMcpOn: true` beside `autoAsks`, which keeps its one value `plugin`, in
  `approval/get`, `approval/set` and `engine/status`.
- **Spec 4.** `autoAsks.listedMcp` and the progress line `turn.tool.listedMcp`, in both languages.
- **Spec 6, section 5.** The auto test names `listedMcp` after `plugin` and before `outside`.

Made with [decision 0447](../DECISIONS.md#d0447), accepted by the tech lead on 2026-11-14:

- **Spec 2.** `models.repairToolCalls`, empty by default, from config version 24.
- **Spec 4.** The status line `turn.unreadableCalls`, in both languages.

<a id="section-13"></a>

## 13. Invariants

Property and scripted-model tests hold these for every generated run:

1. No turn sends two proposals to the engine.
2. A committed turn makes no model call after its batch.
3. Every tool call in a stored transcript has exactly one result, after any abort or crash.
4. No proposal is sent twice, across restarts.
5. A proposal from a turn whose context held outside content carries the mark.
6. No model call starts before the previous call's usage was recorded.
7. No turn runs more than 25 tool calls or 40 model calls.
8. Every message the engine stored is taken into exactly one chat queue position, or dropped with a
   reason.
9. Compaction never removes an identifier from what the model sees.
10. A message that joins a turn never sits between a tool call and its result.
11. No call but a read runs from repaired arguments: a held call reaches neither its tool nor the
    engine.

<a id="section-14"></a>

## 14. Security checklist for this spec

- The runtime holds no key and no `confirm` scope; its token is new at each start, lives only in
  memory, and the engine keeps only its hash.
- It sees no environment variable and reads no config file, engine database, key or token file.
- Only the runtime the engine started can say a turn read no outside content; every other path is
  marked.
- Cards come from the stored intent, never from model text; propose arguments are typed, checked
  without coercion, and carry money as decimal strings.
- A repair changes a call's form, never a value of a call that is not a read, and never a string;
  a repaired call that is not a read is held for the model to send again, never sent or run.
- The runtime fills the agent and the wallet; the model never picks them.
- A deployer's token name reaches the model only through a tool that marks the turn.
- No proposal is retried, after a failure or a restart.
- Prompts and tool results never reach a log.
- A listed MCP server reaches the agent only through the answers to its calls, each outside
  content; while one is on, every turn of its agent starts marked, and no listed tool proposes.
