# 0467. The typing indicator shows as the owner's message arrives

Status: Accepted

Accepted by the lead on 2026-11-28.

## Context

[Decision 0372](0372-the-bot-shows-the-typing-indicator-while-a-turn-runs.md) sends the typing
indicator when a turn starts (`chat/turnStarted`). On the owner's install a message took 0.5 s
from Telegram's update to the turn's start: 300 ms of the intake's batch window, then the engine's
inbox and the runtime. For that half second the chat showed nothing, so the bot felt slow to
notice the message before the agent did any work.

## Decision

It amends decision 0372's start.

- **At ingress.** The intake sends the typing indicator once the moment it takes a post the agent
  will read, before the post waits for its batch or reaches the engine. It goes as decision 0372's
  replaceable call, and is never awaited by the post.
- **One pace per chat.** The intake and the replies share a `TypingPace`: when the indicator last
  went to each chat. The turn's indicator goes at its start only when 4 seconds have passed since
  the last one, and else at the moment they have, then every 4 seconds as before. A send that never
  reached the chat (dropped or failed) is forgotten, so the next one may go at once.
- **The rest of 0372 stands:** the 4-second renewal, the dropped sends, the 5 failures in a row.

## Consequences

- The owner sees the indicator about half a second sooner, as fast as Telegram answers one call.
- A turn that starts within 4 seconds of the message sends no second indicator, so the chat spends
  no extra call.
- An edit, a forward and an empty post show no indicator: they are answered at once and reach no
  agent.

## Alternatives

- **Send it in the update intake, before screening and fast commands.** A fast command answers in
  well under a second, and a screened secret is deleted; the indicator would show for messages
  the agent never reads.
- **A second loop at ingress.** Two loops for one chat would send twice every 4 seconds; one pace
  shared by the two senders keeps one indicator.
