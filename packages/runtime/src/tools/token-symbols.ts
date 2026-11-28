import { BinferenceError, err, type JsonValue, ok, type Result } from "@binference/core";
import { operations } from "@binference/protocol";
import type { ToolOutcome, ToolRunContext } from "../loop/turn-records.js";
import { parseArgumentsJson } from "./arguments-json.schema.js";
import type { AgentTool } from "./define-tool.js";
import { failedAnswer } from "./tool-answer.js";
import type { AgentToolParts } from "./tool-client.js";

// A tool that takes a token may take the symbol of one binference verifies on the agent's chain in
// its place, and the runtime turns it into that token's asset id before anything reaches the
// engine (decision 0471). Only the registry's own tokens are found this way: an unlisted token's
// symbol is its deployer's words, so it is never matched, and a symbol two verified tokens share
// names neither. The engine and the card see the asset id alone.

/** Where a tool's arguments name a token, such as `["amount", "asset"]`. */
export type TokenPath = readonly string[];

interface JsonObject {
  readonly [key: string]: JsonValue;
}

// A registry symbol as a model writes one: USDC, BTCB, slisBNB, USD1. An asset id holds a colon
// and a slash, so it never reads as one.
const symbolText = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,19}$/u;

// Stands in for a symbol while the tool checks the rest of its arguments; it names no chain and
// never reaches the engine.
const standIn = "symbol:pending/symbol:pending";

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valueAt(value: JsonValue, path: TokenPath): JsonValue | undefined {
  return path.reduce<JsonValue | undefined>(
    (at, key) => (isObject(at) ? at[key] : undefined),
    value,
  );
}

function withValueAt(value: JsonValue, path: TokenPath, put: string): JsonValue {
  const [key, ...rest] = path;
  if (key === undefined || !isObject(value)) {
    return put;
  }
  const inner = value[key];
  return { ...value, [key]: inner === undefined ? put : withValueAt(inner, rest, put) };
}

// The paths whose value is a symbol, not an asset id; anything else stays for the schema to judge.
function symbolPaths(value: JsonValue, paths: readonly TokenPath[]): readonly TokenPath[] {
  return paths.filter((path) => {
    const at = valueAt(value, path);
    return typeof at === "string" && symbolText.test(at);
  });
}

function filled(
  value: JsonValue,
  paths: readonly TokenPath[],
  put: (symbol: string) => string,
): string {
  const done = paths.reduce((at, path) => {
    const symbol = valueAt(value, path);
    return typeof symbol === "string" ? withValueAt(at, path, put(symbol)) : at;
  }, value);
  return JSON.stringify(done);
}

type Reader = Pick<AgentToolParts, "agent" | "client">;

// The chains the agent's wallets are on, each once: a CAIP-10 account ends with its address.
async function agentChains({ agent, client }: Reader, signal: AbortSignal): Promise<string[]> {
  const page = await client.call("wallet/list", { agent }, { signal });
  const chains = page.items
    .filter((item) => item.archivedAt === undefined)
    .map(({ address }) => address.slice(0, address.lastIndexOf(":")));
  return [...new Set(chains)];
}

// The verified tokens whose symbol is this one, in any case, on each of the chains.
async function verifiedMatches(
  { agent, client }: Reader,
  search: { readonly chains: readonly string[]; readonly symbol: string },
  signal: AbortSignal,
): Promise<readonly string[]> {
  const wanted = search.symbol.toLowerCase();
  const found = await Promise.all(
    search.chains.map(async (chain) => {
      const args = operations["asset/search"].args.safeParse({
        chain,
        query: search.symbol,
        agent,
      });
      if (!args.success) {
        return [];
      }
      const view = await client.call("asset/search", args.data, { signal });
      return view.items
        .filter((item) => item.verified && item.symbol.toLowerCase() === wanted)
        .map((item) => item.asset);
    }),
  );
  return found.flat();
}

function unresolved(tool: string, symbol: string): string {
  return `${tool} not run: binference verifies no single token with the symbol ${symbol} on this agent's chain. Find the token with token_search, or give its asset id.`;
}

// Each symbol's asset id, or the words the model reads when one has none or more than one.
async function resolved(
  reader: Reader,
  ask: { readonly tool: string; readonly symbols: readonly string[] },
  signal: AbortSignal,
): Promise<Result<ReadonlyMap<string, string>, string>> {
  const chains = await agentChains(reader, signal);
  const each = await Promise.all(
    [...new Set(ask.symbols)].map(async (symbol) => {
      const [only, ...others] = await verifiedMatches(reader, { chains, symbol }, signal);
      return { symbol, asset: others.length === 0 ? only : undefined };
    }),
  );
  const found = new Map<string, string>();
  for (const { symbol, asset } of each) {
    if (asset === undefined) {
      return err(unresolved(ask.tool, symbol));
    }
    found.set(symbol, asset);
  }
  return ok(found);
}

// A failed read refuses the call before anything is proposed, so the model reads it as a result.
async function resolvedOrFailed(
  reader: Reader,
  ask: { readonly tool: string; readonly symbols: readonly string[] },
  signal: AbortSignal,
): Promise<ReadonlyMap<string, string> | ToolOutcome> {
  try {
    const found = await resolved(reader, ask, signal);
    return found.ok ? found.value : { text: found.error, isError: true };
  } catch (error) {
    if (error instanceof BinferenceError) {
      return failedAnswer(ask.tool, error);
    }
    throw error;
  }
}

function takenLine(found: ReadonlyMap<string, string>): string {
  const each = [...found].map(([symbol, asset]) => `${symbol} as asset ${asset}`);
  return `binference took ${each.join(" and ")}, the tokens it verifies on this agent's chain.`;
}

async function runResolved(
  tool: AgentTool,
  call: {
    readonly value: JsonValue;
    readonly paths: readonly TokenPath[];
    readonly reader: Reader;
  },
  context: ToolRunContext,
): Promise<ToolOutcome> {
  const symbols = call.paths.flatMap((path) => {
    const at = valueAt(call.value, path);
    return typeof at === "string" ? [at] : [];
  });
  const found = await resolvedOrFailed(call.reader, { tool: tool.name, symbols }, context.signal);
  if ("isError" in found) {
    return found;
  }
  const real = tool.prepare(
    filled(call.value, call.paths, (symbol) => found.get(symbol) ?? symbol),
  );
  if (!real.ready) {
    return { text: real.text, isError: true };
  }
  // The tool's own run decides what an engine failure means: a proposal's uncertain end throws.
  const outcome = await real.run(context);
  return { ...outcome, text: `${takenLine(found)}\n${outcome.text}` };
}

/**
 * Lets a tool take, at each of `paths`, the symbol of a token binference verifies on the agent's
 * chain in place of its asset id (decision 0471). The call's other arguments are checked as the
 * tool checks them; when it runs, the agent's wallets name its chain, `asset/search` finds the
 * registry's verified tokens with that symbol in any case, and only when exactly one does is the
 * tool run with its asset id. Otherwise the call fails before the engine hears of it, with words
 * that send the model to `token_search` or the asset id. A call that names asset ids runs as it
 * was, with no read before it.
 */
export function withTokenSymbols(
  tool: AgentTool,
  paths: readonly TokenPath[],
  reader: Reader,
): AgentTool {
  return {
    ...tool,
    prepare(argumentsText) {
      const json = parseArgumentsJson(argumentsText);
      const named = json.ok ? symbolPaths(json.value, paths) : [];
      if (!json.ok || named.length === 0) {
        return tool.prepare(argumentsText);
      }
      const checked = tool.prepare(filled(json.value, named, () => standIn));
      if (!checked.ready) {
        return checked;
      }
      const call = { value: json.value, paths: named, reader };
      return { ...checked, run: async (context) => runResolved(tool, call, context) };
    },
  };
}
