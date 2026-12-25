import { OPERATIONS, Operations, type OperationSpec } from "./generated/operations.js";
import type { OperationId, OperationParams, OperationResult } from "./types.js";
import {
  API_VERSION,
  DEFAULT_BASE_URL,
  DEFAULT_MAX_RETRIES,
  DEFAULT_MAX_RETRY_WAIT_MS,
  DEFAULT_TIMEOUT_MS,
  VERSION,
  CustomDomainError,
  defaultSleep,
  send,
  type ClientOptions,
  type RequestOptions,
} from "./core.js";

const env = (name: string): string | undefined => {
  const p = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const v = p?.env?.[name];
  return v ? v.trim() : undefined;
};

const runtime = (): string => {
  const p = (globalThis as { process?: { version?: string } }).process;
  return p?.version ? `node/${p.version}` : "unknown";
};

/** Raw call to a route the spec does not list. Prefer the typed methods. */
export interface RawRequest {
  method: string;
  /** Path under the base URL, such as /applications. */
  path: string;
  query?: Record<string, unknown>;
  body?: unknown;
  headers?: Record<string, string>;
}

/** The address without the slashes at its end. A loop, not a pattern, so its time grows only with their number. */
function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}

/**
 * The CustomDomain™ server client. One typed method per public API operation, named by its operationId.
 *
 *     import { CustomDomain } from "@customdomain/node";
 *     const cd = new CustomDomain(); // reads CUSTOMDOMAIN_API_KEY
 *     const app = await cd.createApplication({ body: { name: "Acme" } });
 *     const { token } = await cd.createWidgetToken({ body: { app_id: app.id } });
 */
export class CustomDomain extends Operations {
  /** Every public operation: method, path and how it is sent. */
  static readonly operations = OPERATIONS;
  static readonly VERSION = VERSION;
  static readonly API_VERSION = API_VERSION;

  readonly baseURL: string;
  readonly apiVersion: string | null;
  readonly #apiKey: string | undefined;
  readonly #options: ClientOptions;
  readonly #core: Parameters<typeof send>[1];

  constructor(options: ClientOptions = {}) {
    super();
    this.#options = options;
    this.#apiKey = options.apiKey ?? env("CUSTOMDOMAIN_API_KEY");
    this.baseURL = withoutTrailingSlashes(options.baseURL ?? env("CUSTOMDOMAIN_BASE_URL") ?? DEFAULT_BASE_URL);
    this.apiVersion = options.apiVersion === undefined ? API_VERSION : options.apiVersion;
    const isBrowser = typeof (globalThis as { window?: unknown }).window !== "undefined" && typeof (globalThis as { document?: unknown }).document !== "undefined";
    if (isBrowser && !options.dangerouslyAllowBrowser && this.#apiKey && /^(cd|sk)_(live|test)_/.test(this.#apiKey)) {
      throw new CustomDomainError(
        "A CustomDomain™ secret key must not be used in a browser, where anyone can read it. Mint a widget token on your server instead, or pass dangerouslyAllowBrowser: true.",
        { code: "secret_key_in_browser" }
      );
    }
    const f = options.fetch ?? (globalThis as { fetch?: typeof fetch }).fetch;
    if (!f) throw new CustomDomainError("No fetch is available. Use Node 18 or later, or pass options.fetch.", { code: "no_fetch" });
    this.#core = {
      fetch: f,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
      maxRetryWaitMs: options.maxRetryWaitMs ?? DEFAULT_MAX_RETRY_WAIT_MS,
      sleep: options.sleep ?? defaultSleep,
    };
  }

  /** A copy of this client with some options changed, such as another key or API date. */
  withOptions(options: ClientOptions): CustomDomain {
    return new CustomDomain({ ...this.#options, apiKey: this.#apiKey, ...options });
  }

  /** Call one operation by its operationId. The typed methods call this. */
  call<K extends OperationId>(operationId: K, params: OperationParams<K>, options?: RequestOptions): Promise<OperationResult<K>> {
    return this._call(operationId, params as object, options) as Promise<OperationResult<K>>;
  }

  /**
   * Every item of a list, page after page. Works on operations that take a cursor query parameter and
   * answer next_cursor; the items are the answer's one array field (or the field you name).
   *
   *     for await (const c of cd.paginate("listConnections", { query: { limit: 100 } })) console.log(c.domain);
   */
  async *paginate<K extends OperationId>(
    operationId: K,
    params: OperationParams<K> = {} as OperationParams<K>,
    options?: RequestOptions & { itemsField?: string }
  ): AsyncGenerator<PageItem<OperationResult<K>>> {
    const spec = OPERATIONS[operationId] as OperationSpec;
    if (!spec || !spec.query.includes("cursor")) {
      throw new CustomDomainError(`${operationId} does not take a cursor, so it cannot be paged.`, { code: "not_pageable" });
    }
    let cursor: string | undefined = ((params as { query?: Record<string, unknown> }).query?.cursor as string) || undefined;
    // Every cursor asked for so far. A page that hands one back would make the walk read forever.
    const seen = new Set<string>();
    if (cursor) seen.add(cursor);
    for (;;) {
      const p = params as { query?: Record<string, unknown> };
      const page = (await this._call(operationId, { ...p, query: { ...(p.query || {}), cursor } }, options)) as Record<string, unknown>;
      const field = options?.itemsField ?? Object.keys(page || {}).find((k) => Array.isArray(page[k]));
      for (const item of (field ? (page[field] as unknown[]) : []) || []) yield item as PageItem<OperationResult<K>>;
      const next = page?.next_cursor;
      if (typeof next !== "string" || !next) return;
      if (seen.has(next)) {
        throw new CustomDomainError(`${operationId} answered a next_cursor it had already given, so the walk was stopped.`, { code: "cursor_loop", status: 200 });
      }
      seen.add(next);
      cursor = next;
    }
  }

  /**
   * Mint a widget token on your server (POST /v1/tokens). Give the application's client_secret in the request,
   * or call with an API key (the client's own, or apiKey in the options), and not both. With a client_secret the
   * call carries no Authorization header, whatever key the client holds. With neither it throws a TypeError,
   * and so does a client_secret together with a per-call apiKey, before anything is sent.
   *
   *     const { token } = await cd.mintToken({ application_id: app.id, domain: "shop.example.com", end_user_ref: user.id });
   */
  async mintToken(request: TokenRequest, options: RequestOptions = {}): Promise<CreatedToken> {
    if (!request || !nonEmpty(request.application_id)) throw new TypeError("mintToken: application_id is required");
    const hasSecret = nonEmpty(request.client_secret);
    const callKey = nonEmpty(options.apiKey);
    if (hasSecret && callKey) throw new TypeError("mintToken: give client_secret or an API key, not both");
    if (!hasSecret && !callKey && !nonEmpty(this.#apiKey)) {
      throw new TypeError("mintToken: give client_secret in the request or an API key (apiKey in the client or the options)");
    }
    const body: TokenRequest = { ...request };
    if (!hasSecret) delete body.client_secret;
    const out = (await this._call("createWidgetToken", { body }, hasSecret ? { ...options, apiKey: null } : options)) as Partial<CreatedToken> | null;
    if (!out || !nonEmpty(out.token)) throw new CustomDomainError("mintToken: the answer carried no token.", { code: "invalid_response" });
    return out as CreatedToken;
  }

  /**
   * Every connection that matches, one row at a time, following next_cursor page after page. query is the
   * list filter (status, app_id, end_user_ref, dns_hosting); limit is the page size, not a cap: break out of
   * the loop when you have enough. A page that hands back a cursor already seen ends the walk with a
   * cursor_loop error.
   *
   *     for await (const c of cd.listAllConnections({ status: "live" })) console.log(c.domain);
   */
  listAllConnections(
    query: NonNullable<OperationParams<"listConnections">["query"]> = {},
    options?: RequestOptions
  ): AsyncGenerator<PageItem<OperationResult<"listConnections">>> {
    return this.paginate("listConnections", { query } as OperationParams<"listConnections">, options);
  }

  /** Call a route by method and path, for one the spec does not list yet. */
  request<T = unknown>(raw: RawRequest, options?: RequestOptions): Promise<T> {
    const method = raw.method.toUpperCase();
    const spec: OperationSpec = {
      method: method as OperationSpec["method"],
      path: raw.path,
      pathParams: [],
      query: Object.keys(raw.query || {}),
      headers: [],
      body: raw.body === undefined ? null : "json",
      response: "json",
      auth: [],
      anonymous: false,
    };
    return this.#send(spec, { query: raw.query, body: raw.body, headers: raw.headers }, options) as Promise<T>;
  }

  protected _call(operationId: OperationId, params: object, options?: RequestOptions): Promise<unknown> {
    const spec = OPERATIONS[operationId] as OperationSpec | undefined;
    if (!spec) return Promise.reject(new CustomDomainError(`Unknown operation ${operationId}.`, { code: "unknown_operation" }));
    return this.#send(spec, params as Params, options);
  }

  #send(spec: OperationSpec, params: Params, options: RequestOptions = {}): Promise<unknown> {
    let path = spec.path;
    for (const name of spec.pathParams) {
      const v = params.path?.[name];
      if (v === undefined || v === null || v === "") {
        return Promise.reject(new CustomDomainError(`Missing path parameter ${name} for ${spec.method} ${spec.path}.`, { code: "missing_parameter" }));
      }
      path = path.replace(`{${name}}`, encodeURIComponent(String(v)));
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params.query || {})) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) for (const x of v) qs.append(k, String(x));
      else qs.append(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    }
    const url = this.baseURL + path + (qs.size ? `?${qs}` : "");

    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": `customdomain-node/${VERSION} ${runtime()}`,
      "X-CustomDomain-SDK": `customdomain-node/${VERSION}`,
      ...(this.#options.defaultHeaders || {}),
    };
    const version = options.apiVersion === undefined ? this.apiVersion : options.apiVersion;
    if (version) headers["CustomDomain-Version"] = version;
    const key = options.apiKey === undefined ? this.#apiKey : options.apiKey;
    if (key) headers.Authorization = `Bearer ${key}`;
    for (const [k, v] of Object.entries(params.headers || {})) if (v !== undefined && v !== null) headers[k] = String(v);
    Object.assign(headers, options.headers || {});

    return send(
      {
        method: spec.method,
        url,
        body: spec.body ? { kind: spec.body, value: params.body } : undefined,
        response: spec.response,
        headers,
      },
      this.#core,
      options
    );
  }
}

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** The body of POST /v1/tokens. */
export type TokenRequest = NonNullable<OperationParams<"createWidgetToken">["body"]>;
/** The answer of POST /v1/tokens. */
export type CreatedToken = OperationResult<"createWidgetToken">;

type Params = { path?: Record<string, unknown>; query?: Record<string, unknown>; headers?: Record<string, unknown>; body?: unknown };
/** The item type of a paged answer: the element of its array field. */
export type PageItem<R> = R extends object ? Exclude<{ [F in keyof R]-?: NonNullable<R[F]> extends readonly (infer I)[] ? I : never }[keyof R], undefined> : unknown;
