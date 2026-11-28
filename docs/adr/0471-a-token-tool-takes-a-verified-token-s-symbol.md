# 0471. A token tool takes a verified token's symbol

Status: Accepted

Accepted by the lead on 2026-11-28.

## Context

On the owner's install, "how much would it cost to bridge 1 USDC to my Base wallet?" made three
model calls: `token_search` for USDC, `bridge_quote`, then the answer. The live facts already name
USDC with its asset id (decision 0469), and the bridge tool texts say to take it from there, yet
the model still looked the token up first. Each model call is a round trip of about 2 seconds that
no cache shortens. Every tool that takes a token took a CAIP-19 asset id only, and the shared
search sentence told the model to search every asset before a quote or a proposal.

The registry's tokens are binference's own data: their symbols are not outside content. An
unlisted token's symbol is its deployer's words (runtime spec, section 5.4), so a symbol may stand
for a token only when the registry vouches for it.

## Decision

- **What takes a symbol.** `quote`, `bridge_quote`, `swap`, `buy`, `sell`, `send` and `bridge` take,
  in each field that names a token, either the asset id or the symbol of a token binference
  verifies on the agent's chain, such as `USDC` or `BNB`. Tool texts say so for each field.
- **How it resolves.** In the runtime, before the engine call: the agent's wallets (`wallet/list`)
  name its chains, and `asset/search` on each finds the registry's tokens. A symbol resolves only
  when exactly one verified token has that symbol, in any case, across those chains. Both reads are
  local to the engine and reach nothing outside it.
- **Safety rule.** An unlisted token never resolves by symbol, nor does a name match, an ambiguous
  symbol or a symbol on another chain. Such a call fails before the engine hears of it, telling the
  model to use `token_search` or the asset id. The resolved asset id is what the engine checks, the
  card shows and the call's result names, in a line before the tool's own answer. Nothing new is
  trusted from the model's text: the symbol only selects among tokens the engine already vouches
  for.
- **The call's other arguments** are checked as before, with a stand-in for each symbol, so a
  malformed call is refused at once with the schema's words and no read.
- **Search texts.** The shared search sentence keeps "use it for every asset" in a sentence of its
  own that the MCP server still uses, since MCP tools take asset ids only. The agent's
  `token_search` text says to use it only for a token the live facts do not name and binference
  does not verify by symbol. The `safe-swap` skill says the same.

## Consequences

- The measured bridge quote drops from three model calls to two, about 2 seconds.
- A call with a symbol makes two or more local engine reads before its own call, a few
  milliseconds.
- The transcript keeps the call as the model wrote it, with the symbol; its result names the
  asset id taken.
- The model still writes amounts in base units, so it must know the token's decimals, as before.
- The MCP copy of `safe-swap` now says a symbol may stand for a token, which MCP tools refuse with
  their schema's words. MCP copies already keep agent-only words.

## Alternatives

- **Leave it to the tool texts.** Decision 0469 and its tool text change already told the model;
  the measured turn shows it still searches.
- **Resolve in the engine.** The engine's request schemas and every client would change, and the
  protocol would take a second way to name a token. The runtime alone has the habit to fix.
- **Resolve from the live facts' balances.** They list only held tokens, so "quote 1 USDC" for a
  token the agent does not hold would still search.
- **Accept any symbol `asset/search` matches.** It also matches names and held unlisted tokens;
  their words are outside content and could pick a token the owner never meant.
