import type { Clock } from "@binference/core";
import { APIError, OpenAI } from "openai";
import type { ReasoningEffort } from "../control/runtime-settings.schema.js";
import type { ModelEvent } from "../loop/model-event.js";
import type { ModelTransport } from "../loop/ports.js";
import type { ModelRequest } from "../loop/turn-records.js";
import { chatFailureOf } from "./chat-failure.schema.js";
import { chatPayloadOf } from "./chat-payload.js";
import { createModelFetch } from "./model-fetch.js";
import type { StreamingHttp } from "./ports.js";
import { reduceChatStream } from "./reduce-chat-stream.js";

/** One Chat Completions model at one provider, and what the transport reaches it through. */
export interface ChatCompletionsOptions {
  /** The provider's base URL, such as `https://api.openai.com/v1`. */
  readonly baseUrl: string;
  /** The provider's key; a provider without one is called without an `authorization` header. */
  readonly apiKey?: string;
  /** The model's id at the provider. */
  readonly model: string;
  /** How long the provider may take to start its answer, in milliseconds. */
  readonly timeoutMs: number;
  readonly http: StreamingHttp;
  readonly clock: Clock;
  /**
   * The reasoning effort each call asks for (decision 0470), until the provider refuses it; none
   * when absent.
   */
  readonly reasoningEffort?: ReasoningEffort;
}

// The client refuses to start without a key; a provider called without one gets this text, which
// the fetch never sends.
const noKey = "no-key";

const silentLogger = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
};

/**
 * The one place a Chat Completions client is built (check:model-clients), for the transport and
 * the model check. Every option is set, so no environment variable the client reads
 * (OPENAI_API_KEY, OPENAI_BASE_URL, OPENAI_ORG_ID, OPENAI_PROJECT_ID, OPENAI_ADMIN_KEY,
 * OPENAI_WEBHOOK_SECRET, OPENAI_LOG) changes a call; the headers OPENAI_CUSTOM_HEADERS would add
 * never pass the fetch, which sets the key itself.
 */
export function createChatClient(options: ChatCompletionsOptions): OpenAI {
  return new OpenAI({
    apiKey: options.apiKey ?? noKey,
    adminAPIKey: null,
    organization: null,
    project: null,
    webhookSecret: null,
    baseURL: options.baseUrl,
    dataResidency: null,
    timeout: options.timeoutMs,
    maxRetries: 0,
    fetch: createModelFetch({
      http: options.http,
      baseUrl: options.baseUrl,
      headers: options.apiKey === undefined ? {} : { authorization: `Bearer ${options.apiKey}` },
    }),
    fetchOptions: {},
    defaultHeaders: {},
    defaultQuery: {},
    logLevel: "off",
    logger: silentLogger,
    dangerouslyAllowBrowser: false,
  });
}

/** The reasoning effort a transport asks for, which it forgets once the provider refuses it. */
interface EffortAsked {
  current(): ReasoningEffort | undefined;
  refused(): void;
}

/** One call of a transport: the request, the model, and the effort it asks for while it may. */
interface StreamCall {
  readonly request: ModelRequest;
  readonly model: string;
  readonly clock: Clock;
  readonly effort: EffortAsked;
}

function effortAsked(given: ReasoningEffort | undefined): EffortAsked {
  let asked = given;
  return {
    current: () => asked,
    refused: () => {
      asked = undefined;
    },
  };
}

// A provider that takes no reasoning effort, or not this one, names the parameter in its 400, as
// OpenAI does for a model that does not reason.
function refusesEffort(error: ErrorOptions["cause"]): boolean {
  return error instanceof APIError && error.status === 400 && error.param === "reasoning_effort";
}

async function* streamOf(
  client: OpenAI,
  call: StreamCall,
  signal: AbortSignal,
): AsyncGenerator<ModelEvent, void, undefined> {
  try {
    const asked = call.effort.current();
    const payload = chatPayloadOf(call.request, {
      model: call.model,
      ...(asked === undefined ? {} : { reasoningEffort: asked }),
    });
    const chunks = await client.chat.completions.create(payload, { signal });
    yield* reduceChatStream(chunks, signal);
  } catch (error) {
    if (call.effort.current() !== undefined && refusesEffort(error)) {
      // The request never started an answer: it goes once more without the effort, and so does
      // every later call of the transport.
      call.effort.refused();
      yield* streamOf(client, call, signal);
      return;
    }
    const failure = chatFailureOf(error, { signal, nowMs: call.clock.now() });
    yield { type: "error", ...failure };
  }
}

/**
 * A {@link ModelTransport} over the official `openai` client's Chat Completions, for the
 * `binference` and `openai` provider kinds (runtime spec, section 8.1): no retries, no logging,
 * no setting from the environment, and every request through {@link createModelFetch}. Each call
 * streams its answer reduced into the loop's events and ends with one `done` or one classified
 * `error`; it never throws. A call asks for the reasoning effort until the provider refuses it by
 * name; that call goes once more without it, and no later call asks for it.
 */
export function createChatCompletionsTransport(options: ChatCompletionsOptions): ModelTransport {
  const client = createChatClient(options);
  const effort = effortAsked(options.reasoningEffort);
  return {
    stream: (request, signal) =>
      streamOf(client, { request, model: options.model, clock: options.clock, effort }, signal),
  };
}
