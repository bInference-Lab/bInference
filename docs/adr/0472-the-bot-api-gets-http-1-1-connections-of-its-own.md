# 0472. The Bot API gets HTTP/1.1 connections of its own

Status: Accepted

Accepted by the lead on 2026-11-28.

## Context

Every Bot API request, the poll worker's long polls among them, goes through binference's outbound
HTTP and its connection pools (decision 0347). undici 8 offers HTTP/2 by default, and Telegram's
Bot API accepts it, so the bot ran on one HTTP/2 connection to `api.telegram.org`: each long poll,
message, edit and file read was a stream on it.

A stream given up on that connection leaves the connection open. When the path to Telegram goes
dead without a reset, as after a change of network or a NAT that forgets the connection, the poll
ends at its own timeout, and the next poll and every message the bot sends go on the same dead
connection and wait out their own timeouts too, until the system ends the socket, which takes
minutes. A test that drops every byte of one connection both ways showed it: on HTTP/2 every later
request failed on the one connection; on HTTP/1.1 the next request opened a new connection and got
its answer.

On HTTP/1.1, undici closes an idle connection after 4 seconds unless the server says otherwise, and
Telegram does not, so the first message after a pause of more than 4 seconds would open a new TLS
connection.

## Decision

The outbound pools take a list of long-poll origins from the composition root, which names
`https://api.telegram.org` (`botApiOrigin` of `@binference/telegram`). A long-poll origin's pool,
direct or through the owner's proxy, uses HTTP/1.1 only, each request on a connection of its own,
at most 10 connections at once, and keeps an idle connection 30 seconds. A request that ends
without its answer closes its connection, so the next request opens a new one. Every other origin
keeps undici's defaults.

## Consequences

- After a dead path, the bot polls and sends again on a new connection at the next request, and the
  poll watch's restart (no `getUpdates` answered for 120 seconds) reaches Telegram on a fresh
  connection.
- The long poll holds one connection; messages and edits use others, kept 30 seconds after their
  last use. A first message after more than 30 seconds of quiet opens a new TLS connection, which
  the shared HTTP/2 connection did not need.
- The list is data from the composition root: the platform names no service. A Bot API server the
  owner runs elsewhere keeps the defaults.

## Alternatives

- Keep HTTP/2 and end the connection after a stream times out. undici gives no call to end one
  origin's HTTP/2 connection; replacing the whole pool would end every other service's requests
  under way too.
- HTTP/2 pings to find a dead connection. undici pings every 60 seconds and ends the connection only
  when a ping fails with an error; a ping that gets no answer leaves it open.
- HTTP/1.1 for every origin, or a 30-second idle time for every origin. Other services, RPC nodes
  among them, may close idle connections sooner without saying so, and a request sent on a
  connection the server had closed can fail after it may have reached the server, which the money
  path cannot retry.
