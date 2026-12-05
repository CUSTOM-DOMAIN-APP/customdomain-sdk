/**
 * Server helpers (`customdomain-js/server`): the two calls an integrator's backend makes most.
 *
 *   - `createToken` trades an application's client secret, or one of your API keys, for a short-lived widget
 *     token (`POST /v1/tokens`). The browser gets the token, never the secret or the key.
 *   - `listConnections` reads every connection, following `next_cursor` page by page (`GET /v1/connections`).
 *     `listConnectionsPage` reads one page.
 *
 * This entry point is for a server. It refuses to run where a `window` and a `document` exist, because a
 * client secret or an API key in a page is readable by anyone who opens it. `src/index.ts` never imports this
 * file, so the browser bundle and the `<script>` bundle do not carry it.
 *
 * Field names here are the API's own (`application_id`, `end_user_ref`, `next_cursor`), exactly as the REST
 * reference spells them, so a body or a row can be checked against the reference without a mapping table.
 *
 * It needs a global `fetch` (Node 18 and up), or pass your own as `fetch`. It imports nothing.
 */

const DEFAULT_API = "https://api.customdomain.ai";

/**
 * Thrown when the API answers with an error. `code` is the API's stable machine code, or `http_<status>`
 * when the answer carried none. A 429 or any 5xx is transient; another 4xx answers the same way until the
 * request changes. A network failure is not this class: `fetch` rejects with its own `TypeError`.
 */
export class CustomDomainApiError extends Error {
  readonly code: string;
  readonly details?: string;
  /** HTTP status of the answer. */
  readonly status: number;
  /** The id of the call (`request_id`, the same as the `X-Request-Id` header). Quote it to support. */
  readonly requestId?: string;
  constructor(code: string, message: string, status: number, details?: string, requestId?: string) {
    super(message);
    this.name = "CustomDomainApiError";
    this.code = code;
    this.status = status;
    this.details = details;
    this.requestId = requestId;
  }
}

/** How a call reaches the API. */
export interface ServerOptions {
  /**
   * An API key, sent as the bearer. `listConnections` needs one (an `app` scoped token minted by
   * `createToken` also works there). `createToken` needs one unless the request carries `client_secret`.
   */
  apiKey?: string;
  /** The API origin, without `/v1`. Default `https://api.customdomain.ai`. */
  apiBase?: string;
  /** The `fetch` to use. Default: the global one. */
  fetch?: typeof fetch;
  /** Cancels the call. For `listConnections` it also stops the walk between pages. */
  signal?: AbortSignal;
}

/** The body of `POST /v1/tokens`. */
export interface CreateTokenRequest {
  application_id: string;
  /** The application's client secret. Leave it out when `apiKey` is given in the options. */
  client_secret?: string;
  /** Binds the token to one hostname. */
  domain?: string;
  /** Hostnames the token may act on, so a flow with several domains needs one token. */
  domains?: string[];
  /** Your own id for the end user the token is for (at most 256 characters). */
  end_user_ref?: string;
  /** The end user's email address. It is kept on the API side and never put in the token. */
  end_user_email?: string;
  /**
   * `connect` (the default) is an end user's token for the widget. `app` lets your server act as the whole
   * application; never hand an `app` token to a browser.
   */
  scope?: "connect" | "app";
}

/** The answer of `POST /v1/tokens`. */
export interface CreatedToken {
  /** The widget token. Hand this to `open({ token })` in the browser. */
  token: string;
  token_type: string;
  /** Lifetime in seconds. */
  expires_in: number;
  scope?: "connect" | "app";
  /** The token's id. Keep it on your server: it revokes this token alone where that is enabled. */
  token_id?: string;
}

export type ConnectionStatus = "pending" | "propagating" | "live" | "failed";

/**
 * One connection, as `GET /v1/connections` returns it. The fields every row carries are typed; the row has
 * more (see the REST reference), reachable by name.
 */
export interface Connection {
  id: string;
  application_id: string;
  domain: string;
  setup_type: string;
  status: ConnectionStatus;
  created_at: string;
  host?: string;
  provider_id?: string;
  end_user_ref?: string;
  batch_id?: string;
  managed?: boolean;
  sandbox?: boolean;
  last_checked_at?: string;
  [field: string]: unknown;
}

/** The filters of `GET /v1/connections`. Each is optional. */
export interface ListConnectionsQuery {
  /** Keep one application's connections. Ignored for an `app` scoped token, which is fixed to its own. */
  app_id?: string;
  status?: ConnectionStatus;
  /** Keep the connections by who runs their DNS. */
  dns_hosting?: "hosted" | "moving" | "any";
  /** Keep the connections made for this end user id. */
  end_user_ref?: string;
  /** Rows per page, 1 to 1000. The API's default is 500. */
  limit?: number;
  /** Where to start: a `next_cursor` from an earlier page. Leave it out for the first page. */
  cursor?: string;
}

/** One page of `GET /v1/connections`. */
export interface ConnectionsPage {
  connections: Connection[];
  /** Rows in this page, not the total. */
  count: number;
  /** Present only when more rows remain. Pass it back as `cursor`. */
  next_cursor?: string;
}

function refuseBrowser(): void {
  const g = globalThis as { window?: unknown; document?: unknown };
  if (typeof g.window !== "undefined" && typeof g.document !== "undefined") {
    throw new Error(
      "customdomain-js/server is for your server: a client secret or an API key must never be in a page",
    );
  }
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

async function call(
  method: "GET" | "POST",
  path: string,
  options: ServerOptions,
  body?: unknown,
): Promise<unknown> {
  const doFetch = options.fetch ?? (globalThis as { fetch?: typeof fetch }).fetch;
  if (typeof doFetch !== "function") {
    throw new TypeError("customdomain-js/server: no fetch here; use Node 18 or newer, or pass one as `fetch`");
  }
  // Trailing slashes are cut with a loop, not a pattern, so a long run of them costs one pass.
  let base = options.apiBase || DEFAULT_API;
  let end = base.length;
  while (end > 0 && base.charCodeAt(end - 1) === 47) end--;
  base = base.slice(0, end);
  const headers: Record<string, string> = { accept: "application/json" };
  if (nonEmpty(options.apiKey)) headers.authorization = `Bearer ${options.apiKey.trim()}`;
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  if (options.signal) init.signal = options.signal;
  const res = await doFetch(`${base}/v1${path}`, init);
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

async function toApiError(res: Response): Promise<CustomDomainApiError> {
  const headerId = res.headers?.get?.("x-request-id") || undefined;
  try {
    const body = (await res.json()) as { code?: unknown; title?: unknown; details?: unknown; request_id?: unknown };
    return new CustomDomainApiError(
      nonEmpty(body.code) ? body.code : `http_${res.status}`,
      nonEmpty(body.title) ? body.title : res.statusText || `HTTP ${res.status}`,
      res.status,
      nonEmpty(body.details) ? body.details : undefined,
      nonEmpty(body.request_id) ? body.request_id : headerId,
    );
  } catch {
    return new CustomDomainApiError(`http_${res.status}`, res.statusText || `HTTP ${res.status}`, res.status, undefined, headerId);
  }
}

/**
 * Mints a widget token on your server (`POST /v1/tokens`).
 *
 * Give the application's `client_secret` in the request, or an `apiKey` in the options, and not both. With
 * neither, or with both, it throws a `TypeError` before anything is sent.
 *
 * ```ts
 * import { createToken } from "customdomain-js/server";
 *
 * const { token } = await createToken(
 *   { application_id: "app_123", domain: "shop.example.com", end_user_ref: user.id },
 *   { apiKey: process.env.CUSTOMDOMAIN_API_KEY },
 * );
 * // send `token` to the browser for open({ token })
 * ```
 */
export async function createToken(request: CreateTokenRequest, options: ServerOptions = {}): Promise<CreatedToken> {
  refuseBrowser();
  if (!request || !nonEmpty(request.application_id)) {
    throw new TypeError("createToken: application_id is required");
  }
  const hasSecret = nonEmpty(request.client_secret);
  const hasKey = nonEmpty(options.apiKey);
  if (!hasSecret && !hasKey) {
    throw new TypeError("createToken: give client_secret in the request or apiKey in the options");
  }
  if (hasSecret && hasKey) {
    throw new TypeError("createToken: give client_secret or apiKey, not both");
  }
  // Only the documented fields are sent, and only the ones that were given.
  const body: Record<string, unknown> = { application_id: request.application_id };
  if (hasSecret) body.client_secret = request.client_secret;
  if (request.domain !== undefined) body.domain = request.domain;
  if (request.domains !== undefined) body.domains = request.domains;
  if (request.end_user_ref !== undefined) body.end_user_ref = request.end_user_ref;
  if (request.end_user_email !== undefined) body.end_user_email = request.end_user_email;
  if (request.scope !== undefined) body.scope = request.scope;
  const out = (await call("POST", "/tokens", options, body)) as Partial<CreatedToken> | null;
  if (!out || !nonEmpty(out.token)) {
    throw new CustomDomainApiError("invalid_response", "createToken: the answer carried no token", 200);
  }
  return out as CreatedToken;
}

/**
 * Reads one page of connections (`GET /v1/connections`). To read them all, use {@link listConnections}, or
 * pass the page's `next_cursor` back as `cursor` until a page has none.
 */
export async function listConnectionsPage(
  query: ListConnectionsQuery = {},
  options: ServerOptions = {},
): Promise<ConnectionsPage> {
  refuseBrowser();
  if (!nonEmpty(options.apiKey)) {
    throw new TypeError("listConnections: apiKey is required in the options");
  }
  if (query.limit !== undefined && (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 1000)) {
    throw new RangeError("listConnections: limit must be a whole number from 1 to 1000");
  }
  const params = new URLSearchParams();
  if (nonEmpty(query.app_id)) params.set("app_id", query.app_id);
  if (nonEmpty(query.status)) params.set("status", query.status);
  if (nonEmpty(query.dns_hosting)) params.set("dns_hosting", query.dns_hosting);
  if (nonEmpty(query.end_user_ref)) params.set("end_user_ref", query.end_user_ref);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (nonEmpty(query.cursor)) params.set("cursor", query.cursor);
  const qs = params.toString();
  const out = (await call("GET", `/connections${qs ? `?${qs}` : ""}`, options)) as Partial<ConnectionsPage> | null;
  if (!out || !Array.isArray(out.connections)) {
    throw new CustomDomainApiError("invalid_response", "listConnections: the answer carried no connections list", 200);
  }
  const page: ConnectionsPage = {
    connections: out.connections,
    count: typeof out.count === "number" ? out.count : out.connections.length,
  };
  if (nonEmpty(out.next_cursor)) page.next_cursor = out.next_cursor;
  return page;
}

/**
 * Reads every connection that matches, one row at a time, fetching the next page only when the rows of the
 * current one have been taken. It follows `next_cursor` until a page has none.
 *
 * ```ts
 * import { listConnections } from "customdomain-js/server";
 *
 * for await (const connection of listConnections({ status: "live" }, { apiKey: process.env.CUSTOMDOMAIN_API_KEY })) {
 *   console.log(connection.domain);
 * }
 * ```
 *
 * `query.limit` is the page size, not a cap on the rows: stop the loop with `break` when you have enough.
 * `query.cursor` starts the walk from a saved place. A page that hands back the cursor it was asked with, or
 * one seen earlier in the walk, ends the walk with a `cursor_loop` error instead of reading forever.
 */
export async function* listConnections(
  query: ListConnectionsQuery = {},
  options: ServerOptions = {},
): AsyncGenerator<Connection, void, undefined> {
  const seen = new Set<string>();
  let cursor = nonEmpty(query.cursor) ? query.cursor : undefined;
  if (cursor !== undefined) seen.add(cursor);
  for (;;) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error("listConnections: aborted");
    }
    const pageQuery: ListConnectionsQuery = { ...query };
    if (cursor === undefined) delete pageQuery.cursor;
    else pageQuery.cursor = cursor;
    const page = await listConnectionsPage(pageQuery, options);
    for (const connection of page.connections) yield connection;
    if (page.next_cursor === undefined) return;
    if (seen.has(page.next_cursor)) {
      throw new CustomDomainApiError("cursor_loop", "listConnections: the API returned a cursor it had already given", 200);
    }
    seen.add(page.next_cursor);
    cursor = page.next_cursor;
  }
}
