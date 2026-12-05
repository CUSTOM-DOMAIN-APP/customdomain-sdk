// Server helpers (customdomain-js/server), run against the BUILT files (dist/). `pnpm -r build` first.
// No network: every call goes to a stand-in fetch that records the request and plays a canned answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createToken, listConnections, listConnectionsPage, CustomDomainApiError } from "../dist/server.js";
import { createRequire } from "node:module";

// The CommonJS build, loaded the way a CommonJS server loads it.
const cjs = createRequire(import.meta.url)("../dist/server.cjs");

// Fake credentials, built from parts so no scanner mistakes them for real ones.
const KEY = ["cd", "test", "fake", "key"].join("_");
const CLIENT_SECRET = ["fake", "client", "secret"].join("-");

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A fetch stand-in: answers from `answers` in order (a function is called with the request) and records each call. */
function fakeFetch(...answers) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const call = {
      url: String(url),
      origin: u.origin,
      path: u.pathname,
      query: Object.fromEntries(u.searchParams),
      method: init.method,
      headers: init.headers ?? {},
      body: init.body === undefined ? undefined : JSON.parse(init.body),
      signal: init.signal,
    };
    calls.push(call);
    const next = answers.shift();
    if (next === undefined) throw new Error(`unexpected call ${calls.length}: ${url}`);
    return typeof next === "function" ? next(call) : next;
  };
  return { fetch, calls };
}

const conn = (n) => ({
  id: `conn_${n}`,
  application_id: "app_1",
  domain: `d${n}.example.com`,
  setup_type: "manual",
  status: "live",
  created_at: "2026-12-01T00:00:00Z",
});
const collect = async (iterable) => {
  const out = [];
  for await (const row of iterable) out.push(row);
  return out;
};

// ---- createToken ---------------------------------------------------------------------------------------------------

test("createToken with an API key posts to /v1/tokens with the key as the bearer and no client_secret", async () => {
  const answer = { token: "tok.fake.jwt", token_type: "Bearer", expires_in: 900, scope: "connect", token_id: "tok_1" };
  const { fetch, calls } = fakeFetch(json(201, answer));
  const out = await createToken(
    { application_id: "app_1", domain: "shop.example.com", end_user_ref: "user_7", end_user_email: "a@example.com" },
    { apiKey: KEY, fetch },
  );
  assert.deepEqual(out, answer);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.customdomain.ai/v1/tokens");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(calls[0].headers["content-type"], "application/json");
  assert.deepEqual(calls[0].body, {
    application_id: "app_1",
    domain: "shop.example.com",
    end_user_ref: "user_7",
    end_user_email: "a@example.com",
  });
});

test("createToken with a client secret sends it in the body and sends no bearer", async () => {
  const { fetch, calls } = fakeFetch(json(201, { token: "tok.fake.jwt", token_type: "Bearer", expires_in: 900 }));
  const out = await createToken(
    { application_id: "app_1", client_secret: CLIENT_SECRET, domains: ["a.example.com", "b.example.com"], scope: "app" },
    { fetch },
  );
  assert.equal(out.token, "tok.fake.jwt");
  assert.equal(calls[0].headers.authorization, undefined);
  assert.deepEqual(calls[0].body, {
    application_id: "app_1",
    client_secret: CLIENT_SECRET,
    domains: ["a.example.com", "b.example.com"],
    scope: "app",
  });
});

test("createToken sends only the documented fields", async () => {
  const { fetch, calls } = fakeFetch(json(201, { token: "t", token_type: "Bearer", expires_in: 900 }));
  await createToken({ application_id: "app_1", applicationId: "x", extra: 1, domain: undefined }, { apiKey: KEY, fetch });
  assert.deepEqual(calls[0].body, { application_id: "app_1" });
});

test("createToken refuses bad input before anything is sent", async () => {
  const { fetch, calls } = fakeFetch();
  await assert.rejects(createToken({}, { apiKey: KEY, fetch }), TypeError);
  await assert.rejects(createToken({ application_id: "  " }, { apiKey: KEY, fetch }), TypeError);
  await assert.rejects(createToken({ application_id: "app_1" }, { fetch }), /client_secret in the request or apiKey/);
  await assert.rejects(createToken({ application_id: "app_1", client_secret: "" }, { apiKey: "", fetch }), TypeError);
  await assert.rejects(
    createToken({ application_id: "app_1", client_secret: CLIENT_SECRET }, { apiKey: KEY, fetch }),
    /not both/,
  );
  assert.equal(calls.length, 0);
});

test("an API error becomes a CustomDomainApiError with the code, status, details and request id", async () => {
  const { fetch } = fakeFetch(
    json(403, { code: "forbidden", title: "The key may not mint this token.", details: "needs tokens:mint", request_id: "req_9" }),
    json(429, { code: "rate_limited", title: "Too many token requests." }, { "x-request-id": "req_hdr" }),
    new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" }),
    json(201, { token_type: "Bearer", expires_in: 900 }),
  );
  const run = () => createToken({ application_id: "app_1" }, { apiKey: KEY, fetch });
  await assert.rejects(run, (e) => {
    assert.ok(e instanceof CustomDomainApiError);
    assert.equal(e.name, "CustomDomainApiError");
    assert.deepEqual([e.code, e.status, e.message, e.details, e.requestId], ["forbidden", 403, "The key may not mint this token.", "needs tokens:mint", "req_9"]);
    return true;
  });
  await assert.rejects(run, (e) => e instanceof CustomDomainApiError && e.code === "rate_limited" && e.status === 429 && e.requestId === "req_hdr");
  await assert.rejects(run, (e) => e instanceof CustomDomainApiError && e.code === "http_502" && e.status === 502);
  // A 2xx with no token in it is not handed on as a token.
  await assert.rejects(run, (e) => e instanceof CustomDomainApiError && e.code === "invalid_response");
});

test("apiBase is honoured, with or without a trailing slash", async () => {
  const ok = () => json(201, { token: "t", token_type: "Bearer", expires_in: 900 });
  const { fetch, calls } = fakeFetch(ok(), ok());
  await createToken({ application_id: "app_1" }, { apiKey: KEY, fetch, apiBase: "https://api.staging.test" });
  await createToken({ application_id: "app_1" }, { apiKey: KEY, fetch, apiBase: "https://api.staging.test/" });
  assert.deepEqual(calls.map((c) => c.url), ["https://api.staging.test/v1/tokens", "https://api.staging.test/v1/tokens"]);
  // A long run of trailing slashes is cut just the same.
  const many = fakeFetch(ok());
  await createToken({ application_id: "app_1" }, { apiKey: KEY, fetch: many.fetch, apiBase: "https://api.staging.test" + "/".repeat(50000) });
  assert.equal(many.calls[0].url, "https://api.staging.test/v1/tokens");
});

test("the global fetch is used when none is passed", async () => {
  const real = globalThis.fetch;
  const { fetch, calls } = fakeFetch(json(201, { token: "t", token_type: "Bearer", expires_in: 900 }));
  globalThis.fetch = fetch;
  try {
    assert.equal((await createToken({ application_id: "app_1" }, { apiKey: KEY })).token, "t");
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = real;
  }
});

// ---- listConnectionsPage -------------------------------------------------------------------------------------------

test("listConnectionsPage reads one page and sends each filter under the API's own name", async () => {
  const { fetch, calls } = fakeFetch(json(200, { connections: [conn(1), conn(2)], count: 2, next_cursor: "c2" }));
  const page = await listConnectionsPage(
    { app_id: "app_1", status: "live", dns_hosting: "hosted", end_user_ref: "user 7&x", limit: 2, cursor: "c1" },
    { apiKey: KEY, fetch },
  );
  assert.deepEqual(page, { connections: [conn(1), conn(2)], count: 2, next_cursor: "c2" });
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].origin + calls[0].path, "https://api.customdomain.ai/v1/connections");
  assert.equal(calls[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(calls[0].body, undefined);
  // The values come back whole, so they were encoded on the way out.
  assert.deepEqual(calls[0].query, { app_id: "app_1", status: "live", dns_hosting: "hosted", end_user_ref: "user 7&x", limit: "2", cursor: "c1" });
});

test("listConnectionsPage with no filters sends no query string, and a last page has no next_cursor", async () => {
  const { fetch, calls } = fakeFetch(json(200, { connections: [], count: 0 }));
  const page = await listConnectionsPage({}, { apiKey: KEY, fetch });
  assert.equal(calls[0].url, "https://api.customdomain.ai/v1/connections");
  assert.deepEqual(page, { connections: [], count: 0 });
  assert.equal("next_cursor" in page, false);
});

test("listConnectionsPage refuses a missing key and a bad limit before anything is sent", async () => {
  const { fetch, calls } = fakeFetch();
  await assert.rejects(listConnectionsPage({}, { fetch }), TypeError);
  for (const limit of [0, -1, 1001, 1.5, Number.NaN, "10"]) {
    await assert.rejects(listConnectionsPage({ limit }, { apiKey: KEY, fetch }), RangeError);
  }
  assert.equal(calls.length, 0);
});

test("listConnectionsPage does not pass on an answer with no connections list", async () => {
  const { fetch } = fakeFetch(json(200, { count: 0 }), json(403, { code: "forbidden", title: "No." }));
  await assert.rejects(listConnectionsPage({}, { apiKey: KEY, fetch }), (e) => e instanceof CustomDomainApiError && e.code === "invalid_response");
  await assert.rejects(listConnectionsPage({}, { apiKey: KEY, fetch }), (e) => e instanceof CustomDomainApiError && e.status === 403);
});

// ---- listConnections (paging) --------------------------------------------------------------------------------------

test("listConnections follows next_cursor to the end and yields every row once, in order", async () => {
  const { fetch, calls } = fakeFetch(
    json(200, { connections: [conn(1), conn(2)], count: 2, next_cursor: "c2" }),
    json(200, { connections: [conn(3), conn(4)], count: 2, next_cursor: "c3" }),
    json(200, { connections: [conn(5)], count: 1 }),
  );
  const rows = await collect(listConnections({ status: "live", limit: 2 }, { apiKey: KEY, fetch }));
  assert.deepEqual(rows.map((r) => r.id), ["conn_1", "conn_2", "conn_3", "conn_4", "conn_5"]);
  assert.equal(calls.length, 3);
  // The first page carries no cursor; each later one carries the cursor of the page before, and the filters stay.
  assert.deepEqual(calls.map((c) => c.query), [
    { status: "live", limit: "2" },
    { status: "live", limit: "2", cursor: "c2" },
    { status: "live", limit: "2", cursor: "c3" },
  ]);
  for (const c of calls) assert.equal(c.headers.authorization, `Bearer ${KEY}`);
});

test("listConnections starts from a saved cursor, and does not change the query it was given", async () => {
  const { fetch, calls } = fakeFetch(
    json(200, { connections: [conn(3)], count: 1, next_cursor: "c3" }),
    json(200, { connections: [conn(4)], count: 1 }),
  );
  const query = { cursor: "c2" };
  const rows = await collect(listConnections(query, { apiKey: KEY, fetch }));
  assert.deepEqual(rows.map((r) => r.id), ["conn_3", "conn_4"]);
  assert.deepEqual(calls.map((c) => c.query), [{ cursor: "c2" }, { cursor: "c3" }]);
  assert.deepEqual(query, { cursor: "c2" });
});

test("listConnections fetches a page only when its rows are wanted", async () => {
  const { fetch, calls } = fakeFetch(
    json(200, { connections: [conn(1), conn(2)], count: 2, next_cursor: "c2" }),
    json(200, { connections: [conn(3)], count: 1 }),
  );
  const seen = [];
  for await (const row of listConnections({}, { apiKey: KEY, fetch })) {
    seen.push(row.id);
    if (seen.length === 2) break;
  }
  assert.deepEqual(seen, ["conn_1", "conn_2"]);
  assert.equal(calls.length, 1);
});

test("listConnections walks through an empty page that still has a cursor, and ends on a page with none", async () => {
  const { fetch, calls } = fakeFetch(
    json(200, { connections: [], count: 0, next_cursor: "c2" }),
    json(200, { connections: [conn(1)], count: 1 }),
  );
  assert.deepEqual((await collect(listConnections({}, { apiKey: KEY, fetch }))).map((r) => r.id), ["conn_1"]);
  assert.equal(calls.length, 2);
  const none = fakeFetch(json(200, { connections: [], count: 0 }));
  assert.deepEqual(await collect(listConnections({}, { apiKey: KEY, fetch: none.fetch })), []);
});

test("listConnections stops with cursor_loop when the API repeats a cursor, instead of reading forever", async () => {
  // The same cursor again.
  const same = fakeFetch(
    json(200, { connections: [conn(1)], count: 1, next_cursor: "c2" }),
    json(200, { connections: [conn(2)], count: 1, next_cursor: "c2" }),
  );
  await assert.rejects(collect(listConnections({}, { apiKey: KEY, fetch: same.fetch })), (e) => e instanceof CustomDomainApiError && e.code === "cursor_loop");
  assert.equal(same.calls.length, 2);
  // A cycle of two.
  const cycle = fakeFetch(
    json(200, { connections: [], count: 0, next_cursor: "a" }),
    json(200, { connections: [], count: 0, next_cursor: "b" }),
    json(200, { connections: [], count: 0, next_cursor: "a" }),
  );
  await assert.rejects(collect(listConnections({}, { apiKey: KEY, fetch: cycle.fetch })), (e) => e.code === "cursor_loop");
  assert.equal(cycle.calls.length, 3);
  // The cursor the walk was started from.
  const start = fakeFetch(json(200, { connections: [], count: 0, next_cursor: "c1" }));
  await assert.rejects(collect(listConnections({ cursor: "c1" }, { apiKey: KEY, fetch: start.fetch })), (e) => e.code === "cursor_loop");
});

test("listConnections surfaces an API error from a later page and keeps the rows before it", async () => {
  const { fetch } = fakeFetch(
    json(200, { connections: [conn(1)], count: 1, next_cursor: "c2" }),
    json(500, { code: "internal", title: "Try again." }),
  );
  const seen = [];
  await assert.rejects(async () => {
    for await (const row of listConnections({}, { apiKey: KEY, fetch })) seen.push(row.id);
  }, (e) => e instanceof CustomDomainApiError && e.status === 500);
  assert.deepEqual(seen, ["conn_1"]);
});

test("listConnections hands the signal to every call and stops between pages once it is aborted", async () => {
  const controller = new AbortController();
  const { fetch, calls } = fakeFetch(
    json(200, { connections: [conn(1)], count: 1, next_cursor: "c2" }),
    json(200, { connections: [conn(2)], count: 1 }),
  );
  const seen = [];
  await assert.rejects(async () => {
    for await (const row of listConnections({}, { apiKey: KEY, fetch, signal: controller.signal })) {
      seen.push(row.id);
      controller.abort();
    }
  });
  assert.deepEqual(seen, ["conn_1"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal, controller.signal);
});

// ---- where it runs -------------------------------------------------------------------------------------------------

test("every helper refuses to run in a page, before anything is sent", async () => {
  const { fetch, calls } = fakeFetch();
  globalThis.window = {};
  globalThis.document = {};
  try {
    await assert.rejects(createToken({ application_id: "app_1" }, { apiKey: KEY, fetch }), /for your server/);
    await assert.rejects(listConnectionsPage({}, { apiKey: KEY, fetch }), /for your server/);
    await assert.rejects(collect(listConnections({}, { apiKey: KEY, fetch })), /for your server/);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
  assert.equal(calls.length, 0);
});

test("the server entry point is exported, and the browser bundles do not carry it", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(pkg.exports["./server"].import.default.endsWith("server.js"));
  assert.ok(pkg.exports["./server"].require.default.endsWith("server.cjs"));
  assert.ok(pkg.exports["./server"].import.types.endsWith("server.d.ts"));
  assert.ok(pkg.exports["./server"].require.types.endsWith("server.d.cts"));
  for (const f of ["server.d.ts", "server.d.cts"]) {
    assert.ok(readFileSync(new URL(`../dist/${f}`, import.meta.url), "utf8").includes("listConnections"), f);
  }
  for (const f of ["index.js", "index.cjs", "customdomain-sdk.js"]) {
    const text = readFileSync(new URL(`../dist/${f}`, import.meta.url), "utf8");
    assert.ok(!text.includes("CustomDomainApiError") && !text.includes("client_secret"), f);
  }
  // It imports nothing, so it loads on any server runtime that has fetch.
  assert.ok(!/\bfrom\s*["']|\brequire\(/.test(readFileSync(new URL("../dist/server.js", import.meta.url), "utf8")));
});

test("the CommonJS build works the same way", async () => {
  const { fetch, calls } = fakeFetch(
    json(201, { token: "t", token_type: "Bearer", expires_in: 900 }),
    json(200, { connections: [conn(1)], count: 1, next_cursor: "c2" }),
    json(200, { connections: [conn(2)], count: 1 }),
  );
  assert.equal((await cjs.createToken({ application_id: "app_1" }, { apiKey: KEY, fetch })).token, "t");
  assert.deepEqual((await collect(cjs.listConnections({}, { apiKey: KEY, fetch }))).map((r) => r.id), ["conn_1", "conn_2"]);
  assert.equal(calls.length, 3);
  assert.equal(typeof cjs.listConnectionsPage, "function");
  assert.equal(typeof cjs.CustomDomainApiError, "function");
});
