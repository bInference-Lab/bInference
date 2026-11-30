import {
  BinferenceError,
  err,
  type Http,
  type HttpRequest,
  type HttpResponse,
  type JsonValue,
  type LaunchUploadRefusal,
  ok,
  type Result,
} from "@binference/plugin-sdk";
import type { z } from "zod";
import { envelopeOf } from "./api-answers.schema.js";

// four.meme's API, as its create guide documents it (`four-meme-community/fourmeme-docs`, read at
// 5f7f589b), each endpoint called with throwaway keys on 2026-11-28: every answer came in 0.26 to
// 0.39 s, the public config in 0.7 to 1.2 s.
const apiBase = "https://four.meme/meme-api/v1";

// Each request gets 8 s inside the launcher's 20 s upload, which four calls and the config share.
const callTimeoutMs = 8_000;

/** The steps of a launch's upload, each one request to four.meme's API. */
export type ApiStep = "config" | "nonce" | "login" | "upload" | "create";

/** One request to four.meme's API: its step, its path, and its body. */
export interface ApiCall {
  readonly step: ApiStep;
  readonly path: string;
  readonly method: "GET" | "POST";
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: JsonValue;
  readonly form?: { readonly bytes: Uint8Array; readonly contentType: string };
}

// The codes four.meme answered a refusal with, each meaning one thing: too many requests (`-1115`,
// 11 creates in about 7 minutes cleared in about 3; status 429), this machine or its region
// (status 403 or 451), and at the create step a bad label (`-1009`, with status 400) or a dividend
// minimum of another form (`-2011`).
function codeRefusalOf(
  step: ApiStep,
  answer: { readonly status: number; readonly code: string },
): LaunchUploadRefusal | undefined {
  const { status, code } = answer;
  if (status === 429 || code === "-1115") {
    return "upload_busy";
  }
  if (status === 403 || status === 451) {
    return "upload_region";
  }
  return step === "create" && (code === "-1009" || code === "-2011")
    ? "upload_settings"
    : undefined;
}

// The words four.meme's answers use for each part of a create request it judges, for the file an
// upload sends, and for a refusal of this machine or its region, read only where no code says.
const pictureWords = /image|picture|img/i;
const fileWords = /image|picture|img|file|size|format|type/i;
const raiseWords = /parameter symbol\b|raised ?token|raise token/i;
const settingWords =
  /fee rate|assign|minsharing|label|tax|recipient|divide|burn|liquidity|charity/i;
const wordWords = /name|desc|url|twitter|telegram|web|link/i;
const regionWords = /region|country|countries|restricted|not available in your|unsupported area/i;

const createWords: readonly (readonly [RegExp, LaunchUploadRefusal])[] = [
  [pictureWords, "upload_picture"],
  [raiseWords, "upload_pair_closed"],
  [settingWords, "upload_settings"],
  [wordWords, "upload_words"],
];

// A refusal by its words, the step's own first: what the create request named, or the file the
// upload sent; then this machine or its region.
function wordsRefusalOf(step: ApiStep, msg: string): LaunchUploadRefusal | undefined {
  const own = createWords.find(([words]) => step === "create" && words.test(msg))?.[1];
  const file = step === "upload" && fileWords.test(msg) ? "upload_picture" : undefined;
  return own ?? file ?? (regionWords.test(msg) ? "upload_region" : undefined);
}

/**
 * Why four.meme's API refused a step, as the owner can act on it, by its code where one says and
 * by its words else: too many requests from here, this machine or its region, the picture the
 * upload sent, or a part of the create request; undefined for a refusal the owner cannot act on,
 * which is a fault.
 */
function refusalOf(
  step: ApiStep,
  answer: { readonly status: number; readonly code: string; readonly msg: string },
): LaunchUploadRefusal | undefined {
  return codeRefusalOf(step, answer) ?? wordsRefusalOf(step, answer.msg);
}

// An answer's words as a fault may name them: one line, printable, cut short.
const wordsOf = (msg: string): string => msg.replaceAll(/[^\x20-\x7e]/g, " ").slice(0, 160);

function unavailable(step: ApiStep, status: number): BinferenceError {
  return new BinferenceError({
    code: "fourmeme.api_unavailable",
    message: `four.meme's API did not answer the launch's ${step} step (status ${status}).`,
    retryable: true,
  });
}

function refused(step: ApiStep, msg: string): BinferenceError {
  return new BinferenceError({
    code: "fourmeme.api_refused",
    message: `four.meme's API refused the launch's ${step} step: ${wordsOf(msg)}`,
  });
}

// An answer as the launcher reads it: its status, and its envelope's code, words and data once it
// is an API answer at all.
interface Answered {
  readonly status: number;
  readonly code: string;
  readonly msg: string;
  readonly data?: JsonValue;
  readonly isApi: boolean;
}

function answeredOf(response: HttpResponse): Answered {
  const isJson = (response.headers["content-type"] ?? "").includes("json");
  const envelope = isJson ? envelopeOf(response.body) : undefined;
  if (envelope === undefined) {
    return { status: response.status, code: "", msg: "", isApi: false };
  }
  const { code, msg, data } = envelope;
  const read = { status: response.status, code: String(code), msg: msg ?? "", isApi: true };
  return data === undefined ? read : { ...read, data };
}

// A refusal of this machine or its region, and too many requests, read so even from a page that
// is no API answer, such as a firewall's.
const blockStatuses: ReadonlySet<number> = new Set([403, 429, 451]);

function failureOf(step: ApiStep, answered: Answered): Result<never, LaunchUploadRefusal> {
  const refusal = refusalOf(step, answered);
  if (refusal !== undefined && (answered.isApi || blockStatuses.has(answered.status))) {
    return err(refusal);
  }
  throw answered.isApi && answered.status < 500
    ? refused(step, answered.msg)
    : unavailable(step, answered.status);
}

/**
 * Reads one answer of four.meme's API: its `data` read by the schema, or the refusal the owner can
 * act on. A refusal of this machine or its region, and too many requests, read as such even from a
 * page that is no API answer. Any other page that is no API answer, a 5xx, or a `data` outside its
 * schema is a fault (`fourmeme.api_unavailable`, retryable); a refusal the owner cannot act on is
 * a fault that names the API's words (`fourmeme.api_refused`).
 */
export function answerOf<T>(
  step: ApiStep,
  response: HttpResponse,
  schema: z.ZodType<T>,
): Result<T, LaunchUploadRefusal> {
  const answered = answeredOf(response);
  if (answered.status >= 300 || answered.code !== "0") {
    return failureOf(step, answered);
  }
  const data = schema.safeParse(answered.data);
  if (!data.success) {
    throw unavailable(step, answered.status);
  }
  return ok(data.data);
}

function bodyOf(call: ApiCall): Pick<HttpRequest, "body" | "bodyBytes"> {
  if (call.form !== undefined) {
    return { bodyBytes: call.form.bytes };
  }
  return call.json === undefined ? {} : { body: JSON.stringify(call.json) };
}

/** Sends one request to four.meme's API within 8 seconds and the caller's signal. */
export async function sendApi(
  http: Http,
  call: ApiCall,
  signal: AbortSignal,
): Promise<HttpResponse> {
  const type = call.form?.contentType ?? (call.json === undefined ? undefined : "application/json");
  const typed = type === undefined ? {} : { "content-type": type };
  return http.request({
    method: call.method,
    url: `${apiBase}${call.path}`,
    headers: { accept: "application/json", ...typed, ...call.headers },
    ...bodyOf(call),
    signal: AbortSignal.any([signal, AbortSignal.timeout(callTimeoutMs)]),
  });
}
