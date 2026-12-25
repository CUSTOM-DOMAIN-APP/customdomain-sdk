/**
 * The HTTP core of @customdomain/node: every operation goes through request().
 *
 * It adds the credential, the pinned API date (CustomDomain-Version), the SDK name and version, an
 * Idempotency-Key header on every POST (the same key on each retry; it makes a retry safe only where the workspace
 * has idempotency switched on and the operation uses it), a per attempt timeout, an abort signal and
 * retries with backoff and jitter that honour Retry-After. An answer that is not 2xx becomes one of the
 * typed errors below, carrying the request id to quote to support.
 */
import type { components } from "./generated/schema.js";

/** The version of this package. A test keeps it equal to package.json. */
export const VERSION = "0.1.0";
/** The API date this release was generated against, sent as CustomDomain-Version on every call. */
export const API_VERSION = "2026-11-28";
export const DEFAULT_BASE_URL = "https://api.customdomain.ai/v1";
export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_RETRIES = 2;
/** A Retry-After longer than this is not waited for: the error is thrown so the caller decides. */
export const DEFAULT_MAX_RETRY_WAIT_MS = 60_000;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8_000;

/** A stable machine code from the API. New codes may appear; treat one you do not know as an unknown error. */
export type ErrorCode = components["schemas"]["ErrorCode"] | (string & {});
/** The proof of work a 428 asks for. */
export interface Challenge {
  value: string;
  bits: number;
  expiresAt: string;
}

/** Options for one call. They override the client's defaults. */
export interface RequestOptions {
  /** Sent as Idempotency-Key. A POST gets a fresh one when you do not pass it; every retry sends the same key. */
  idempotencyKey?: string;
  /** Give up on one attempt after this many milliseconds. 0 turns the timeout off. */
  timeoutMs?: number;
  /** Retries after the first attempt. 0 turns retries off. */
  maxRetries?: number;
  /** Abort the call. The promise rejects with the signal's reason and nothing is retried. */
  signal?: AbortSignal;
  /** Extra headers for this call. */
  headers?: Record<string, string>;
  /** Use another credential for this call, such as a widget token or the management key. null sends no credential. */
  apiKey?: string | null;
  /** The API date for this call. null sends none, so the application's pinned date applies. */
  apiVersion?: string | null;
}

/** Options of a client. */
export interface ClientOptions {
  /** Your API key (cd_live_ or cd_test_). Defaults to the CUSTOMDOMAIN_API_KEY environment variable. */
  apiKey?: string;
  /** API base URL including /v1. Defaults to CUSTOMDOMAIN_BASE_URL, then https://api.customdomain.ai/v1. */
  baseURL?: string;
  /** API date sent as CustomDomain-Version. null sends none. Defaults to the date this release was generated against. */
  apiVersion?: string | null;
  /** Per attempt timeout in milliseconds. Default 60000. */
  timeoutMs?: number;
  /** Retries after the first attempt, for a network failure, a timeout, a 408, a 429 or a 5xx. Default 2. */
  maxRetries?: number;
  /** The longest Retry-After the client waits for before it throws instead. Default 60000. */
  maxRetryWaitMs?: number;
  /** Headers sent on every call. */
  defaultHeaders?: Record<string, string>;
  /** A fetch to use instead of the global one (a proxy agent, a test double). */
  fetch?: typeof fetch;
  /** Allow a secret key in a browser. Off by default: a secret key in page code is readable by anyone. */
  dangerouslyAllowBrowser?: boolean;
  /** @internal Waits between retries. Tests replace it. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** The base of every error this package throws for an API answer or a failed call. */
export class CustomDomainError extends Error {
  /** HTTP status of the answer. Unset for a network failure or a timeout. */
  readonly status?: number;
  /** The API's machine code, such as not_found or rate_limited. */
  readonly code: ErrorCode;
  /** Extra context from the API, when it sent some. */
  readonly details?: string;
  /** X-Request-Id of the answer. Quote it to support. */
  readonly requestId?: string;
  /** The parsed error body, as the API sent it. */
  readonly body?: unknown;
  /** The answer's headers. */
  readonly headers?: Headers;
  /** Milliseconds the API asked you to wait (Retry-After), when it said. */
  readonly retryAfterMs?: number;
  constructor(
    message: string,
    init: {
      status?: number;
      code?: string;
      details?: string;
      requestId?: string;
      body?: unknown;
      headers?: Headers;
      retryAfterMs?: number;
      cause?: unknown;
    } = {}
  ) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = new.target.name;
    this.status = init.status;
    this.code = init.code ?? (init.status ? `http_${init.status}` : "error");
    this.details = init.details;
    this.requestId = init.requestId;
    this.body = init.body;
    this.headers = init.headers;
    this.retryAfterMs = init.retryAfterMs;
  }
}

/** 400: the request is malformed or a field is not accepted. */
export class BadRequestError extends CustomDomainError {}
/** 401: no credential, or one the API does not accept. */
export class AuthenticationError extends CustomDomainError {}
/** 402: the plan or billing standing does not allow this call. */
export class PaymentRequiredError extends CustomDomainError {}
/** 403: the credential is good but may not do this. */
export class PermissionDeniedError extends CustomDomainError {}
/** 404: no such thing, or not visible to this credential. */
export class NotFoundError extends CustomDomainError {}
/** 409: the thing is in a state that refuses this call, or an idempotency key is still running. */
export class ConflictError extends CustomDomainError {}
/** 410: the thing existed and is gone, such as a used link. */
export class GoneError extends CustomDomainError {}
/** 422: the request is well formed but cannot be done, such as an idempotency key reused with another body. */
export class UnprocessableEntityError extends CustomDomainError {}
/** 428: the application asks for a proof of work first. Solve challenge and retry with X-CustomDomain-Challenge. */
export class ChallengeRequiredError extends CustomDomainError {
  readonly challenge?: Challenge;
  constructor(message: string, init: ConstructorParameters<typeof CustomDomainError>[1] & { challenge?: Challenge }) {
    super(message, { ...init, code: init.code ?? "challenge_required" });
    this.challenge = init.challenge;
  }
}
/** 429: too many requests (rate_limited) or the hourly provider read budget is spent (reach_quota). */
export class RateLimitError extends CustomDomainError {}
/** 5xx: the API failed. Retried before it reaches you. */
export class InternalServerError extends CustomDomainError {}
/** No answer: the network failed. The original error is cause. */
export class ConnectionError extends CustomDomainError {}
/** No answer within timeoutMs. */
export class TimeoutError extends ConnectionError {}

/** Every error a call can throw, for exhaustive handling. An abort rejects with the signal's reason instead. */
export type CustomDomainAPIError =
  | BadRequestError
  | AuthenticationError
  | PaymentRequiredError
  | PermissionDeniedError
  | NotFoundError
  | ConflictError
  | GoneError
  | UnprocessableEntityError
  | ChallengeRequiredError
  | RateLimitError
  | InternalServerError
  | ConnectionError
  | TimeoutError
  | CustomDomainError;

const BY_STATUS: Record<number, typeof CustomDomainError> = {
  400: BadRequestError,
  401: AuthenticationError,
  402: PaymentRequiredError,
  403: PermissionDeniedError,
  404: NotFoundError,
  409: ConflictError,
  410: GoneError,
  422: UnprocessableEntityError,
  429: RateLimitError,
};

/** Retry-After as milliseconds: whole seconds or an HTTP date. Undefined when absent or unreadable. */
export function parseRetryAfter(value: string | null | undefined, now: number = Date.now()): number | undefined {
  if (!value) return undefined;
  const v = value.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000);
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** Build the typed error for an answer that is not 2xx. */
export function errorFromResponse(status: number, body: unknown, headers: Headers, statusText = ""): CustomDomainError {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, any>;
  const requestId = headers.get("x-request-id") || (typeof b.request_id === "string" ? b.request_id : undefined);
  const retryAfterMs = parseRetryAfter(headers.get("retry-after"));
  const message =
    (typeof b.title === "string" && b.title) ||
    (typeof b.error_description === "string" && b.error_description) ||
    (typeof b.message === "string" && b.message) ||
    statusText ||
    `HTTP ${status}`;
  const code = (typeof b.code === "string" && b.code) || (typeof b.error === "string" && b.error) || undefined;
  const init = { status, code, details: typeof b.details === "string" ? b.details : undefined, requestId, body, headers, retryAfterMs };
  const text = requestId ? `${message} (request id ${requestId})` : message;
  if (status === 428) {
    const c = b.challenge;
    const challenge = c && typeof c === "object" ? { value: c.value, bits: c.bits, expiresAt: c.expires_at } : undefined;
    return new ChallengeRequiredError(text, { ...init, challenge });
  }
  const Cls = BY_STATUS[status] ?? (status >= 500 ? InternalServerError : CustomDomainError);
  return new Cls(text, init);
}

/** A fresh random key for an Idempotency-Key header. */
export function newIdempotencyKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  let out = "";
  for (let i = 0; i < 32; i++) out += Math.floor(Math.random() * 16).toString(16);
  return out;
}

function backoffMs(attempt: number): number {
  const ceiling = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempt);
  return ceiling / 2 + Math.random() * (ceiling / 2);
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortReason(signal));
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal as AbortSignal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** One HTTP call as the client hands it to the core. */
export interface CoreRequest {
  method: string;
  /** Full URL with the query already on it. */
  url: string;
  body?: { kind: "json" | "form" | "text"; value: unknown };
  /** How to read a 2xx answer. */
  response: "json" | "text" | "none";
  headers: Record<string, string>;
}

const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504]);

/**
 * Send one request with retries. GET, HEAD, OPTIONS, PUT and DELETE are retried on a network failure, a
 * timeout, a 408, a 429 or a 5xx other than 501. A POST is retried the same way because it always carries an
 * Idempotency-Key (where the workspace has idempotency switched on, a repeat answers the first result). A
 * PATCH is retried only on a 429, which the request limiter answers before the call runs, unless you pass
 * an idempotencyKey. A 409 idempotency_in_progress is waited out like a 429.
 */
export async function send(req: CoreRequest, client: Required<Pick<ClientOptions, "timeoutMs" | "maxRetries" | "maxRetryWaitMs">> & { fetch: typeof fetch; sleep: (ms: number, signal?: AbortSignal) => Promise<void> }, call: RequestOptions = {}): Promise<unknown> {
  const timeoutMs = call.timeoutMs ?? client.timeoutMs;
  const maxRetries = Math.max(0, call.maxRetries ?? client.maxRetries);
  const method = req.method.toUpperCase();
  const headers = { ...req.headers };
  let idempotencyKey = call.idempotencyKey ?? Object.entries(headers).find(([k]) => k.toLowerCase() === "idempotency-key")?.[1];
  if (!idempotencyKey && method === "POST") idempotencyKey = newIdempotencyKey();
  if (idempotencyKey) {
    for (const k of Object.keys(headers)) if (k.toLowerCase() === "idempotency-key") delete headers[k];
    headers["Idempotency-Key"] = idempotencyKey;
  }
  const safeToRepeat = method !== "PATCH" || !!call.idempotencyKey;

  let payload: string | undefined;
  if (req.body && req.body.value !== undefined) {
    if (req.body.kind === "json") {
      payload = JSON.stringify(req.body.value);
      headers["Content-Type"] ??= "application/json";
    } else if (req.body.kind === "form") {
      const v = req.body.value;
      payload =
        typeof v === "string"
          ? v
          : new URLSearchParams(
              Object.entries((v || {}) as Record<string, unknown>)
                .filter(([, x]) => x !== undefined && x !== null)
                .map(([k, x]) => [k, String(x)])
            ).toString();
      headers["Content-Type"] ??= "application/x-www-form-urlencoded";
    } else {
      payload = String(req.body.value);
      headers["Content-Type"] ??= "text/plain";
    }
  }

  if (call.signal?.aborted) throw abortReason(call.signal);
  for (let n = 0; ; n++) {
    const ctrl = new AbortController();
    let timedOut = false;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            ctrl.abort();
          }, timeoutMs)
        : undefined;
    const onAbort = () => ctrl.abort();
    call.signal?.addEventListener("abort", onAbort, { once: true });
    let error: CustomDomainError;
    let retryable = false;
    let waitMs: number | undefined;
    try {
      const res = await client.fetch(req.url, { method, headers, body: payload, signal: ctrl.signal });
      if (res.ok) {
        if (req.response === "none" || res.status === 204) {
          await res.body?.cancel?.();
          return undefined;
        }
        const text = await res.text();
        if (req.response === "text") return text;
        if (!text) return undefined;
        const type = res.headers.get("content-type") || "";
        if (!type.includes("json")) return text;
        try {
          return JSON.parse(text);
        } catch (e) {
          throw new CustomDomainError("The API answered with JSON that could not be read.", {
            status: res.status,
            code: "invalid_json",
            requestId: res.headers.get("x-request-id") || undefined,
            headers: res.headers,
            cause: e,
          });
        }
      }
      const text = await res.text().catch(() => "");
      let body: unknown = text;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        /* not JSON: keep the text */
      }
      error = errorFromResponse(res.status, body, res.headers, res.statusText);
      waitMs = error.retryAfterMs;
      const inProgress = res.status === 409 && error.code === "idempotency_in_progress";
      retryable = res.status === 429 || inProgress || (safeToRepeat && RETRY_STATUS.has(res.status));
    } catch (e) {
      if (e instanceof CustomDomainError) throw e;
      if (call.signal?.aborted) throw abortReason(call.signal);
      error = timedOut
        ? new TimeoutError(`No answer within ${timeoutMs} ms.`, { code: "request_timeout", cause: e })
        : new ConnectionError(`Could not reach the API: ${(e as Error)?.message ?? e}`, { code: "connection_error", cause: e });
      retryable = safeToRepeat;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      call.signal?.removeEventListener("abort", onAbort);
    }
    if (!retryable || n >= maxRetries) throw error;
    const wait = waitMs ?? backoffMs(n);
    if (wait > client.maxRetryWaitMs) throw error;
    await client.sleep(wait, call.signal);
  }
}
