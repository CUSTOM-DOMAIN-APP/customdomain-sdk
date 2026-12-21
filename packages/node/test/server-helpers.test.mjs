// @customdomain/node server helpers, run against the BUILT files (dist/). Build first: pnpm -C packages/node build.
// mintToken, listAllConnections and verifySignature: the three calls a backend makes most. No network:
// every call goes to a fake fetch that records what was sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import * as sdk from "../dist/index.js";

const { CustomDomain, CustomDomainError, verifySignature, WebhookVerificationError } = sdk;

const KEY = ["cd", "test", "fake0000000000000000"].join("_");
const SECRET = ["cs", "fake", "client", "secret"].join("_");

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function harness(replies, options = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    return r.clone ? r.clone() : r;
  };
  const cd = new CustomDomain({ apiKey: KEY, fetch, sleep: async () => {}, ...options });
  return { cd, calls };
}

const TOKEN = { token: "jwt.x.y", token_type: "Bearer", expires_in: 900, scope: "connect" };

test("mintToken with an API key posts to /tokens as that key and sends no client_secret", async () => {
  const { cd, calls } = harness([json(201, TOKEN)]);
  const out = await cd.mintToken({ application_id: "app_1", domain: "shop.example.com", end_user_ref: "u_1" });
  assert.equal(out.token, "jwt.x.y");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.match(calls[0].url, /\/tokens$/);
  assert.equal(calls[0].headers.Authorization, "Bearer " + KEY);
  assert.deepEqual(JSON.parse(calls[0].body), { application_id: "app_1", domain: "shop.example.com", end_user_ref: "u_1" });
});

test("mintToken with a client secret sends the secret in the body and no Authorization header, even when the client holds a key", async () => {
  const { cd, calls } = harness([json(201, TOKEN)]);
  await cd.mintToken({ application_id: "app_1", client_secret: SECRET, scope: "connect" });
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(calls[0].body), { application_id: "app_1", client_secret: SECRET, scope: "connect" });
});

test("mintToken refuses a client secret together with a per-call API key, and neither, before anything is sent", async () => {
  const { cd, calls } = harness([json(201, TOKEN)]);
  await assert.rejects(cd.mintToken({ application_id: "app_1", client_secret: SECRET }, { apiKey: KEY }), (e) => e instanceof TypeError && /not both/.test(e.message));
  const none = harness([json(201, TOKEN)], { apiKey: "" });
  await assert.rejects(none.cd.mintToken({ application_id: "app_1" }), (e) => e instanceof TypeError && /client_secret|apiKey/.test(e.message));
  await assert.rejects(cd.mintToken({ application_id: "" }), (e) => e instanceof TypeError && /application_id/.test(e.message));
  assert.equal(calls.length, 0);
  assert.equal(none.calls.length, 0);
});

test("mintToken treats a blank client_secret as absent and uses the key", async () => {
  const { cd, calls } = harness([json(201, TOKEN)]);
  await cd.mintToken({ application_id: "app_1", client_secret: "  " });
  assert.equal(calls[0].headers.Authorization, "Bearer " + KEY);
  assert.equal("client_secret" in JSON.parse(calls[0].body), false);
});

test("mintToken throws when the answer carries no token", async () => {
  const { cd } = harness([json(201, { token_type: "Bearer" })]);
  await assert.rejects(cd.mintToken({ application_id: "app_1" }), (e) => e instanceof CustomDomainError && e.code === "invalid_response");
});

test("listAllConnections walks every page by next_cursor and sends the filter on each", async () => {
  const { cd, calls } = harness([
    json(200, { connections: [{ id: "c1" }, { id: "c2" }], count: 2, next_cursor: "k2" }),
    json(200, { connections: [{ id: "c3" }], count: 1, next_cursor: "k3" }),
    json(200, { connections: [{ id: "c4" }], count: 1 }),
  ]);
  const ids = [];
  for await (const c of cd.listAllConnections({ status: "live", limit: 2 })) ids.push(c.id);
  assert.deepEqual(ids, ["c1", "c2", "c3", "c4"]);
  assert.equal(calls.length, 3);
  assert.ok(!/cursor=/.test(calls[0].url));
  assert.match(calls[1].url, /cursor=k2/);
  assert.match(calls[2].url, /cursor=k3/);
  for (const c of calls) assert.match(c.url, /status=live/);
});

test("listAllConnections stops with cursor_loop when a cursor comes back, however far apart", async () => {
  const again = harness([json(200, { connections: [{ id: "a" }], count: 1, next_cursor: "k1" })]);
  const seen = [];
  await assert.rejects(
    (async () => { for await (const c of again.cd.listAllConnections()) seen.push(c.id); })(),
    (e) => e instanceof CustomDomainError && e.code === "cursor_loop"
  );
  assert.ok(again.calls.length <= 3);
  const cycle = harness([
    json(200, { connections: [], count: 0, next_cursor: "A" }),
    json(200, { connections: [], count: 0, next_cursor: "B" }),
    json(200, { connections: [], count: 0, next_cursor: "A" }),
    json(200, { connections: [], count: 0, next_cursor: "B" }),
  ]);
  await assert.rejects(
    (async () => { for await (const _ of cycle.cd.listAllConnections()) { /* none */ } })(),
    (e) => e.code === "cursor_loop"
  );
  assert.equal(cycle.calls.length, 3);
});

test("verifySignature accepts a delivery signed with the current or the previous secret and names which", () => {
  const current = ["wh", "sec", "_", "current"].join("");
  const previous = ["wh", "sec", "_", "previous"].join("");
  const now = 1_700_000_000;
  const body = JSON.stringify({ id: "evt_9", type: "connection.live", data: {} });
  const sign = (secret) => "sha256=" + createHmac("sha256", secret).update(`${now}.${body}`).digest("hex");
  const headers = (sig) => ({ "CustomDomain-Signature": sig, "CustomDomain-Timestamp": String(now), "CustomDomain-Event-Id": "evt_9" });
  const at = now * 1000;
  assert.equal(verifySignature(body, headers(sign(current)), [current, previous], undefined, at).secretIndex, 0);
  const old = verifySignature(body, headers(sign(previous)), [current, previous], undefined, at);
  assert.equal(old.secretIndex, 1);
  assert.equal(old.eventId, "evt_9");
  // During a rotation the header can hold both values, the new secret's first.
  assert.equal(verifySignature(body, headers(sign(current) + "," + sign(previous)), [previous, current], undefined, at).secretIndex, 0);
  assert.equal(verifySignature(body, headers(sign(current)), current, undefined, at).secretIndex, 0);
  assert.throws(() => verifySignature(body, headers(sign("other")), [current, previous], undefined, at), (e) => e instanceof WebhookVerificationError && e.code === "signature_mismatch");
  assert.throws(() => verifySignature(body, headers(sign(current)), [current, previous], 60, at + 120_000), (e) => e instanceof WebhookVerificationError);
  assert.throws(() => verifySignature(body, headers(sign(current)), [], undefined, at), (e) => e.code === "missing_secret");
});
