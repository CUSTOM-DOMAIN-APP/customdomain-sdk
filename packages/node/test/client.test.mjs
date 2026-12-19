// @customdomain/node, run against the BUILT files (dist/). Build first: pnpm -C packages/node build.
// No network: every call goes to a fake fetch that records what was sent and answers from a script
// or from responses recorded from the production API (test/fixtures).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import * as sdk from "../dist/index.js";
import * as jsWebhooks from "customdomain-js/webhooks";

const {
  CustomDomain,
  OPERATIONS,
  API_VERSION,
  VERSION,
  NotFoundError,
  AuthenticationError,
  ChallengeRequiredError,
  RateLimitError,
  InternalServerError,
  ConnectionError,
  TimeoutError,
  ConflictError,
  CustomDomainError,
  parseWebhook,
  verifyWebhook,
  WebhookVerificationError,
  WEBHOOK_EVENT_TYPES,
  SPEC_SHA256,
} = sdk;

const here = new URL(".", import.meta.url);
const spec = JSON.parse(readFileSync(new URL("../../../spec/openapi-v1.json", here), "utf8"));
const pkg = JSON.parse(readFileSync(new URL("../package.json", here), "utf8"));
const fixture = (name) => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, here), "utf8"));
const KEY = ["cd", "test", "fake0000000000000000"].join("_");

const json = (status, body, headers = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A client whose fetch answers from replies (one per attempt) and records each request. */
function harness(replies, options = {}) {
  const calls = [];
  const waits = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (typeof r === "function") return r(init);
    return r.clone ? r.clone() : r;
  };
  const cd = new CustomDomain({ apiKey: KEY, fetch, sleep: async (ms) => void waits.push(ms), ...options });
  return { cd, calls, waits };
}

test("every operation in the published spec has a method, with the spec's method and path", () => {
  const METHODS = ["get", "put", "post", "delete", "patch", "head", "options"];
  let n = 0;
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const m of METHODS) {
      if (!item[m]) continue;
      n++;
      const id = item[m].operationId;
      assert.equal(typeof CustomDomain.prototype[id], "function", `no method ${id}`);
      assert.equal(OPERATIONS[id].method, m.toUpperCase(), id);
      assert.equal(OPERATIONS[id].path, path, id);
    }
  }
  assert.equal(Object.keys(OPERATIONS).length, n);
  assert.ok(n >= 244, `only ${n} operations`);
});

test("VERSION matches package.json and the pinned API date is the spec's current one", () => {
  assert.equal(VERSION, pkg.version);
  assert.equal(API_VERSION, fixture("api-versions").body.current);
  assert.match(SPEC_SHA256, /^[0-9a-f]{64}$/);
});

test("sends the key, the API date, the SDK name and JSON; no Idempotency-Key on a GET", async () => {
  const { cd, calls } = harness([json(200, { applications: [], count: 0 })]);
  await cd.listApplications({ query: { limit: 5, cursor: undefined } });
  const [c] = calls;
  assert.equal(c.url, "https://api.customdomain.ai/v1/applications?limit=5");
  assert.equal(c.method, "GET");
  assert.equal(c.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(c.headers["CustomDomain-Version"], "2026-11-28");
  assert.equal(c.headers["X-CustomDomain-SDK"], `customdomain-node/${VERSION}`);
  assert.match(c.headers["User-Agent"], /^customdomain-node\/\S+ node\//);
  assert.equal(c.headers["Idempotency-Key"], undefined);
});

test("apiVersion null sends no date; a call can name its own date and key", async () => {
  const { cd, calls } = harness([json(200, {}), json(200, {})], { apiVersion: null });
  await cd.getMe();
  assert.equal(calls[0].headers["CustomDomain-Version"], undefined);
  await cd.getMe({}, { apiVersion: "2026-11-22", apiKey: "other" });
  assert.equal(calls[1].headers["CustomDomain-Version"], "2026-11-22");
  assert.equal(calls[1].headers.Authorization, "Bearer other");
});

test("a POST gets an Idempotency-Key and sends the same one on every retry of a 503", async () => {
  const { cd, calls, waits } = harness([json(503, { code: "unavailable", title: "Busy" }), json(503, {}), json(201, { id: "app_1", name: "Acme" })]);
  const app = await cd.createApplication({ body: { name: "Acme" } });
  assert.equal(app.id, "app_1");
  assert.equal(calls.length, 3);
  const keys = calls.map((c) => c.headers["Idempotency-Key"]);
  assert.ok(keys[0] && keys.every((k) => k === keys[0]), "same key on each attempt");
  assert.equal(calls[0].body, JSON.stringify({ name: "Acme" }));
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.equal(waits.length, 2);
});

test("a key the caller passes is used as is", async () => {
  const { cd, calls } = harness([json(201, { id: "c_1" })]);
  await cd.createConnection({ body: { domain: "example.com" } }, { idempotencyKey: "order-42" });
  assert.equal(calls[0].headers["Idempotency-Key"], "order-42");
});

test("a 429 waits the Retry-After seconds", async () => {
  const { cd, waits } = harness([json(429, { code: "rate_limited", title: "Slow down" }, { "Retry-After": "2" }), json(200, { providers: [], count: 0 })]);
  await cd.listProviders();
  assert.deepEqual(waits, [2000]);
});

test("a Retry-After longer than maxRetryWaitMs is thrown at once as a RateLimitError", async () => {
  const { cd, calls } = harness([json(429, { code: "reach_quota", title: "Hourly reads spent" }, { "Retry-After": "3600", "X-Request-Id": "req_q" })]);
  await assert.rejects(cd.listProviders(), (e) => {
    assert.ok(e instanceof RateLimitError && e instanceof CustomDomainError);
    assert.equal(e.code, "reach_quota");
    assert.equal(e.retryAfterMs, 3_600_000);
    assert.equal(e.requestId, "req_q");
    return true;
  });
  assert.equal(calls.length, 1);
});

test("a PATCH is not repeated after a 500, but is after a 429", async () => {
  let h = harness([json(500, { code: "internal", title: "Oops" })]);
  await assert.rejects(h.cd.updateApplication({ path: { id: "app_1" }, body: {} }), InternalServerError);
  assert.equal(h.calls.length, 1);
  h = harness([json(429, {}, { "Retry-After": "0" }), json(200, { id: "app_1" })]);
  await h.cd.updateApplication({ path: { id: "app_1" }, body: {} });
  assert.equal(h.calls.length, 2);
});

test("a 5xx that outlasts the retries throws InternalServerError after maxRetries + 1 attempts", async () => {
  const { cd, calls } = harness([json(502, { code: "bad_gateway", title: "Bad gateway" })], { maxRetries: 3 });
  await assert.rejects(cd.getMe(), InternalServerError);
  assert.equal(calls.length, 4);
});

test("a 409 idempotency_in_progress is waited out", async () => {
  const { cd, calls } = harness([json(409, { code: "idempotency_in_progress", title: "Still running" }, { "Retry-After": "1" }), json(201, { id: "c_1" })]);
  await cd.createConnection({ body: { domain: "example.com" } });
  assert.equal(calls.length, 2);
  const other = harness([json(409, { code: "domain_taken", title: "Taken" })]);
  await assert.rejects(other.cd.createConnection({ body: { domain: "example.com" } }), ConflictError);
  assert.equal(other.calls.length, 1);
});

test("errors are typed and carry code, details and the request id", async () => {
  const { cd } = harness([json(404, { code: "not_found", title: "No such connection", details: "con_x" }, { "X-Request-Id": "req_123" })]);
  await assert.rejects(cd.getConnection({ path: { id: "con_x" } }), (e) => {
    assert.ok(e instanceof NotFoundError);
    assert.equal(e.name, "NotFoundError");
    assert.equal(e.status, 404);
    assert.equal(e.code, "not_found");
    assert.equal(e.details, "con_x");
    assert.equal(e.requestId, "req_123");
    assert.match(e.message, /No such connection \(request id req_123\)/);
    return true;
  });
  const a = harness([json(401, { code: "unauthorized", title: "Bad key", request_id: "req_body" })]);
  await assert.rejects(a.cd.getMe(), (e) => e instanceof AuthenticationError && e.requestId === "req_body");
});

test("a 428 carries the challenge and is not retried", async () => {
  const { cd, calls } = harness([json(428, { code: "challenge_required", title: "Prove work", challenge: { value: "v", bits: 12, expires_at: "2030-01-01T00:00:00Z" } })]);
  await assert.rejects(cd.createConnection({ body: { domain: "example.com" } }), (e) => {
    assert.ok(e instanceof ChallengeRequiredError);
    assert.deepEqual(e.challenge, { value: "v", bits: 12, expiresAt: "2030-01-01T00:00:00Z" });
    return true;
  });
  assert.equal(calls.length, 1);
});

test("a network failure is retried, then thrown as ConnectionError with the cause", async () => {
  const boom = () => {
    throw new TypeError("fetch failed");
  };
  const { cd, calls } = harness([boom]);
  await assert.rejects(cd.getMe(), (e) => e instanceof ConnectionError && e.cause instanceof TypeError);
  assert.equal(calls.length, 3);
});

test("a slow answer becomes a TimeoutError", async () => {
  const hang = (init) =>
    new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const { cd } = harness([hang], { timeoutMs: 20, maxRetries: 0 });
  await assert.rejects(cd.getMe(), (e) => e instanceof TimeoutError && e.code === "request_timeout");
});

test("the caller's abort signal stops the call and is not retried", async () => {
  const ctrl = new AbortController();
  const hang = (init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const { cd, calls } = harness([hang]);
  const p = cd.getMe({}, { signal: ctrl.signal });
  ctrl.abort(new Error("stop"));
  await assert.rejects(p, /stop/);
  assert.equal(calls.length, 1);
});

test("path parameters are encoded and a missing one is refused before any call", async () => {
  const { cd, calls } = harness([json(200, { id: "a/b" })]);
  await cd.getApplication({ path: { id: "a/b c" } });
  assert.equal(calls[0].url, "https://api.customdomain.ai/v1/applications/a%2Fb%20c");
  await assert.rejects(cd.getApplication({ path: {} }), (e) => e.code === "missing_parameter");
  assert.equal(calls.length, 1);
});

test("a 204 resolves undefined and a CSV export resolves text", async () => {
  const { cd } = harness([new Response(null, { status: 204 })]);
  assert.equal(await cd.deleteApplication({ path: { id: "app_1" } }), undefined);
  const csv = harness([new Response("a,b\n1,2\n", { status: 200, headers: { "content-type": "text/csv" } })]);
  const csvOp = Object.entries(OPERATIONS).find(([, o]) => o.response === "text")[0];
  const params = { path: Object.fromEntries(OPERATIONS[csvOp].pathParams.map((p) => [p, "x"])) };
  assert.equal(await csv.cd.call(csvOp, params), "a,b\n1,2\n");
});

test("paginate follows next_cursor until it stops", async () => {
  const pages = [
    json(200, { connections: [{ id: "c1" }, { id: "c2" }], count: 2, next_cursor: "k2" }),
    json(200, { connections: [{ id: "c3" }], count: 1 }),
  ];
  const { cd, calls } = harness(pages);
  const ids = [];
  for await (const c of cd.paginate("listConnections", { query: { limit: 2 } })) ids.push(c.id);
  assert.deepEqual(ids, ["c1", "c2", "c3"]);
  assert.match(calls[1].url, /cursor=k2/);
  await assert.rejects(cd.paginate("getMe").next(), (e) => e.code === "not_pageable");
});

test("recorded production answers parse into the typed shapes", async () => {
  for (const name of ["providers", "api-versions"]) {
    const f = fixture(name);
    const { cd } = harness([json(f.status, f.body, f.headers)]);
    const out = name === "providers" ? await cd.listProviders() : await cd.listApiVersions();
    assert.deepEqual(out, f.body);
  }
  const { cd } = harness([json(200, fixture("providers").body)]);
  const p = await cd.listProviders();
  assert.equal(p.count, p.providers.length);
  assert.ok(p.providers.some((x) => x.id === "cloudflare"));
});

test("a secret key is refused in a browser unless allowed", () => {
  globalThis.window = {};
  globalThis.document = {};
  try {
    assert.throws(() => new CustomDomain({ apiKey: KEY, fetch: async () => json(200, {}) }), (e) => e.code === "secret_key_in_browser");
    new CustomDomain({ apiKey: KEY, fetch: async () => json(200, {}), dangerouslyAllowBrowser: true });
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});

test("reads CUSTOMDOMAIN_API_KEY and CUSTOMDOMAIN_BASE_URL", async () => {
  process.env.CUSTOMDOMAIN_API_KEY = "from_env";
  process.env.CUSTOMDOMAIN_BASE_URL = "http://localhost:8080/v1/";
  try {
    const calls = [];
    const cd = new CustomDomain({ fetch: async (u, i) => (calls.push({ u, i }), json(200, {})) });
    await cd.getMe();
    assert.equal(calls[0].u, "http://localhost:8080/v1/me");
    assert.equal(calls[0].i.headers.Authorization, "Bearer from_env");
  } finally {
    delete process.env.CUSTOMDOMAIN_API_KEY;
    delete process.env.CUSTOMDOMAIN_BASE_URL;
  }
});

test("verifyWebhook is the customdomain-js check, and parseWebhook returns the typed event", () => {
  assert.equal(verifyWebhook, jsWebhooks.verifyWebhook);
  assert.equal(WebhookVerificationError, jsWebhooks.WebhookVerificationError);
  const secret = ["wh", "sec", "_", "test", "_", "fake"].join("");
  const now = 1_700_000_000;
  const body = JSON.stringify({ id: "evt_1", type: "connection.live", data: { connection_id: "c_1" } });
  const sig = "sha256=" + createHmac("sha256", secret).update(`${now}.${body}`).digest("hex");
  const headers = { "CustomDomain-Signature": sig, "CustomDomain-Timestamp": String(now), "CustomDomain-Event-Id": "evt_1" };
  const { event, verified } = parseWebhook({ secret, headers, body, now: now * 1000 });
  assert.equal(event.type, "connection.live");
  assert.equal(verified.eventId, "evt_1");
  assert.throws(() => parseWebhook({ secret: "wrong", headers, body, now: now * 1000 }), (e) => e.code === "signature_mismatch");
  assert.ok(WEBHOOK_EVENT_TYPES.includes("connection.live"));
  assert.deepEqual([...WEBHOOK_EVENT_TYPES].sort(), Object.keys(spec.webhooks).sort());
});

test("the CommonJS build loads with require and exposes the same client", () => {
  const require = createRequire(import.meta.url);
  const cjs = require("../dist/index.cjs");
  assert.equal(typeof cjs.CustomDomain, "function");
  assert.equal(typeof cjs.CustomDomain.prototype.createWidgetToken, "function");
  assert.equal(typeof cjs.verifyWebhook, "function");
  assert.equal(cjs.VERSION, VERSION);
});
