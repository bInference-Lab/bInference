# 0470. Each model call asks for a low reasoning effort

Status: Accepted

Accepted by the lead on 2026-11-28.

## Context

No model call names a reasoning effort, so a reasoning model thinks at its provider's default,
which for OpenAI's reasoning models is `medium`. On the owner's install a bridge to its card took
four model calls of 1.7 to 4.7 seconds each, with 14 to 232 output tokens: most of each call was
thinking the owner never saw. A trade's steps are lookups and one proposal, which need little
thought; the engine, not the model, checks every amount, address and limit.

The three provider kinds take an effort differently. Chat Completions (`binference`, the gateway,
and `openai`) takes `reasoning_effort`; OpenAI answers a model that does not reason with a 400
naming the parameter. Messages (`anthropic`) takes a thinking budget, which binference never turns
on.

## Decision

- **`models.reasoningEffort`**: `minimal`, `low`, `medium` or `high`, default `low`, applied live.
  Config version 26 adds it; an older file takes the default.
- **Chat Completions.** Every call to a `binference` or `openai` provider asks for it as
  `reasoning_effort`. A 400 whose `param` is `reasoning_effort` means the model takes none, or not
  this one: that call goes once more without it, before any answer started, and that transport asks
  for it no more.
- **Messages.** An `anthropic` provider gets no effort and no thinking budget, as before.

## Consequences

- A reasoning model answers sooner and costs less per call; a hard question gets less thought
  unless the owner sets `medium` or `high`.
- A model that refuses the effort costs one refused request per transport, then none.
- A provider that ignores the field changes nothing.

## Alternatives

- **No default effort.** Keeps the slow calls the owner measured.
- **`minimal` by default.** Not every reasoning model takes it, and some refuse it; `low` is taken
  by every model that takes an effort at all.
- **A list of models that take it.** It goes stale with each new model; the provider's own refusal
  is the exact answer.
