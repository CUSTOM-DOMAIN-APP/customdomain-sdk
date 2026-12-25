// Runtime tests for customdomain-js, run against the BUILT bundle (dist/index.js),
// which is what npm ships. `pnpm -r build` first; then `pnpm -r test`.
//
// Node's own test runner and a few lines of DOM stand-in: no jsdom, no browser.
// The stand-in records what open() posts into the widget iframe, and a widget
// message is a MessageEvent dispatched on the stand-in window, from the widget
// origin, exactly as the SDK's origin-checked listener expects.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { CustomDomain, CustomDomainError, ChallengeRequiredError } from "../dist/index.js";

const WIDGET = "https://widget.test";
let posted;
let events;

// The one window every stand-in frame exposes, so a message "from the widget frame" has a source
// to name. Node's MessageEvent only takes a MessagePort as `source`, so it is set on the event.
const frameWindow = {
  postMessage(message, targetOrigin) {
    posted.push({ message, targetOrigin });
  },
};

/** A message event as the browser makes it: from `origin`, sent by `source` (the widget frame by default). */
function messageEvent(init, source = frameWindow) {
  const e = new MessageEvent("message", init);
  Object.defineProperty(e, "source", { value: source });
  return e;
}

function fakeFrame() {
  return {
    style: {},
    attrs: {},
    parentNode: null,
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    contentWindow: frameWindow,
  };
}

beforeEach(() => {
  posted = [];
  events = [];
  const win = new EventTarget();
  for (const name of ["customdomain:success", "customdomain:removed"]) {
    win.addEventListener(name, (e) => events.push({ name, detail: e.detail }));
  }
  const body = {
    appendChild(el) {
      el.parentNode = body;
    },
    removeChild(el) {
      el.parentNode = null;
    },
  };
  globalThis.window = win;
  globalThis.document = { body, createElement: () => fakeFrame(), querySelector: () => null };
});

afterEach(() => {
  delete globalThis.window;
  delete globalThis.document;
  delete globalThis.fetch;
});

/** Deliver a message from the widget, as its iframe would. */
function fromWidget(type, payload) {
  window.dispatchEvent(messageEvent({ data: { type, payload }, origin: WIDGET }));
}

/** The `customdomain:init` the SDK posts once the widget says it is ready. */
function initPayload() {
  fromWidget("customdomain:ready");
  const init = posted.find((p) => p.message.type === "customdomain:init");
  assert.ok(init, "open() posted no customdomain:init");
  assert.equal(init.targetOrigin, WIDGET);
  return init.message.payload;
}

test('open({ mode: "reconnect", connectionId }) hands both to the widget', () => {
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET, mode: "reconnect", connectionId: "conn_1" });
  const payload = initPayload();
  assert.equal(payload.config.mode, "reconnect");
  assert.equal(payload.config.connectionId, "conn_1");
  assert.equal(payload.token, "tok");
  sdk.close();
});

test('open({ mode: "reconnect", domain }) works without a connection id: the widget looks the domain up', () => {
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET, mode: "reconnect", domain: "acme.com" });
  const payload = initPayload();
  assert.equal(payload.config.mode, "reconnect");
  assert.equal(payload.config.connectionId, undefined);
  assert.equal(payload.domain, "acme.com");
  sdk.close();
});

test("a reconnect's success reaches onSuccess and customdomain:success with reconnected: true", () => {
  const sdk = new CustomDomain();
  const seen = [];
  sdk.open({
    applicationId: "app_1",
    token: "tok",
    widgetBase: WIDGET,
    mode: "reconnect",
    connectionId: "conn_1",
    onSuccess: (r) => seen.push(r),
  });
  // The payload the widget posts at the end of a reconnect (onReconnectResult).
  const detail = {
    jobId: "conn_1",
    domain: "acme.com",
    setupType: "reconnect",
    provider: "godaddy",
    success: true,
    reconnected: true,
  };
  fromWidget("customdomain:success", detail);
  assert.deepEqual(seen, [detail]);
  assert.deepEqual(
    events.filter((e) => e.name === "customdomain:success").map((e) => e.detail),
    [detail]
  );
  sdk.close();
});

test("a message from another origin is ignored", () => {
  const sdk = new CustomDomain();
  const seen = [];
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET, mode: "reconnect", onSuccess: (r) => seen.push(r) });
  window.dispatchEvent(
    messageEvent({
      data: { type: "customdomain:success", payload: { reconnected: true } },
      origin: "https://elsewhere.test",
    })
  );
  assert.deepEqual(seen, []);
  sdk.close();
});

test("a message from the widget origin whose source is not the widget frame is ignored", async () => {
  const seen = [];
  const calls = [];
  const sdk = new CustomDomain();
  sdk.open({
    applicationId: "app_1",
    token: "tok",
    widgetBase: WIDGET,
    onSuccess: (r) => seen.push(r),
    getToken: (...a) => (calls.push(a), "stolen"),
  });
  const other = { postMessage() {} };
  for (const source of [other, null]) {
    // ready: the init (and the token inside it) must not be posted to a stranger's request.
    window.dispatchEvent(messageEvent({ data: { type: "customdomain:ready" }, origin: WIDGET }, source));
    window.dispatchEvent(messageEvent({ data: { type: "customdomain:success", payload: { ok: true } }, origin: WIDGET }, source));
    window.dispatchEvent(
      messageEvent({ data: { type: "customdomain:token-expired", payload: { domain: "a.example.com" } }, origin: WIDGET }, source)
    );
  }
  await settle();
  assert.deepEqual(posted, [], "something was posted after a message from another source");
  assert.deepEqual(seen, []);
  assert.deepEqual(calls, []);
  // The widget frame itself is still heard.
  fromWidget("customdomain:success", { ok: true });
  assert.deepEqual(seen, [{ ok: true }]);
  sdk.close();
});

test("loadSharedFlow ignores a message from the widget origin whose source is not its frame", () => {
  const seen = [];
  const sdk = new CustomDomain();
  sdk.loadSharedFlow(`${WIDGET}/s/x`, { applicationId: "app_1", token: "tok", widgetBase: WIDGET, onSuccess: (r) => seen.push(r) });
  const other = { postMessage() {} };
  window.dispatchEvent(messageEvent({ data: { type: "customdomain:ready" }, origin: WIDGET }, other));
  window.dispatchEvent(messageEvent({ data: { type: "customdomain:success", payload: { ok: true } }, origin: WIDGET }, other));
  assert.deepEqual(posted, []);
  assert.deepEqual(seen, []);
  fromWidget("customdomain:ready");
  assert.equal(posted.length, 1, "the widget frame's own ready was not answered");
  sdk.close();
});

test('removeDomain() still opens mode "remove", over any mode passed in', () => {
  const sdk = new CustomDomain();
  sdk.removeDomain({ applicationId: "app_1", token: "tok", widgetBase: WIDGET, mode: "reconnect", connectionId: "conn_1" });
  const payload = initPayload();
  assert.equal(payload.config.mode, "remove");
  assert.equal(payload.config.connectionId, "conn_1");
  sdk.close();
});

test("open() without a mode leaves it unset (the widget connects)", () => {
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  assert.equal(initPayload().config.mode, undefined);
  sdk.close();
});

test("checkDomain maps advisories and keeps recordConflicts apart", async () => {
  const caa = { kind: "caa-blocks-letsencrypt", host: "@", type: "CAA", existing: '0 issue "digicert.com"', desired: '0 issue "letsencrypt.org"' };
  const clash = { kind: "replace", host: "www", type: "CNAME", existing: "old.example.net", desired: "edge.customdomain.ai" };
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ domain: "acme.com", provider: "cloudflare", setup_type: "automatic", record_conflicts: [clash], advisories: [caa] }),
    };
  };
  const r = await new CustomDomain({ apiBase: "https://api.test" }).checkDomain("acme.com", { token: "tok" });
  assert.equal(requests[0].url, "https://api.test/v1/domains:check");
  assert.deepEqual(r.advisories, [caa]);
  assert.deepEqual(r.recordConflicts, [clash]);
});

test("checkDomain leaves advisories undefined when the control plane does not send it", async () => {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ domain: "acme.com", provider: null, setup_type: "manual", record_conflicts: [] }),
  });
  const r = await new CustomDomain({ apiBase: "https://api.test" }).checkDomain("acme.com", { token: "tok" });
  assert.equal(r.advisories, undefined);
  assert.deepEqual(r.recordConflicts, []);
});

test("checkDomain maps the key a secure sign-in makes, the DNS hosting verdict, the kept keys and the second provider", async () => {
  const account = {
    account_id: "pa_1", provider: "namecheap", provider_name: "Namecheap", label: "Namecheap (ops)", how: "secure_sign_in",
    owner_kind: "workspace", scope: "selected", zone: "acme.com", ready: true, status: "active",
    application_id: "app_1", key_name: "customdomain", key_expires_at: "2027-01-01T00:00:00Z", last_used_at: "2026-10-01T00:00:00Z",
  };
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      domain: "acme.com", provider: "namecheap", setup_type: "automatic", record_conflicts: [],
      rails: {
        oauth: { available: false, reason: "provider_has_no_oauth" },
        domain_connect: { available: false, reason: "provider_has_no_domain_connect" },
        api_key: { available: true, caveat: "api_eligibility" },
        manual: { available: true },
        cloud_browser: { available: true, key: { rights: ["account"], ends_in_days: null } },
        nameservers: { verdict: "offered", reason: "application_offers" },
        saved_access: { available: true, accounts: [account] },
      },
      recommended_rail: "saved_access",
      also_provider: { provider: "squarespace", provider_name: "Squarespace", reason: "former_google_domains" },
    }),
  });
  const r = await new CustomDomain({ apiBase: "https://api.test" }).checkDomain("acme.com", { token: "tok" });
  assert.deepEqual(r.rails.cloudBrowser, { available: true, key: { rights: ["account"], endsInDays: null } });
  assert.deepEqual(r.rails.apiKey, { available: true, caveat: "api_eligibility" });
  assert.deepEqual(r.rails.nameservers, { verdict: "offered", reason: "application_offers" });
  assert.equal(r.rails.savedAccess.available, true);
  assert.deepEqual(r.rails.savedAccess.accounts, [{
    accountId: "pa_1", provider: "namecheap", providerName: "Namecheap", label: "Namecheap (ops)", how: "secure_sign_in",
    ownerKind: "workspace", scope: "selected", zone: "acme.com", ready: true, status: "active",
    applicationId: "app_1", keyName: "customdomain", keyExpiresAt: "2027-01-01T00:00:00Z", lastUsedAt: "2026-10-01T00:00:00Z",
  }]);
  assert.equal(r.recommendedRail, "saved_access");
  assert.deepEqual(r.alsoProvider, { provider: "squarespace", providerName: "Squarespace", reason: "former_google_domains" });
});

test("checkDomain leaves the newer rail fields absent when the control plane does not send them", async () => {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      domain: "acme.com", provider: "cloudflare", setup_type: "automatic", record_conflicts: [],
      rails: {
        oauth: { available: true, flow: "cloudflare", managed: true },
        domain_connect: { available: false, reason: "provider_has_no_domain_connect" },
        api_key: { available: true },
        manual: { available: true },
      },
      recommended_rail: "oauth",
    }),
  });
  const r = await new CustomDomain({ apiBase: "https://api.test" }).checkDomain("acme.com", { token: "tok" });
  assert.deepEqual(r.rails.oauth, { available: true, flow: "cloudflare", managed: true });
  assert.equal("key" in r.rails.oauth, false);
  assert.equal(r.rails.cloudBrowser, undefined);
  assert.equal(r.rails.nameservers, undefined);
  assert.equal(r.rails.savedAccess, undefined);
  assert.equal(r.alsoProvider, undefined);
  assert.equal(r.recommendedRail, "oauth");
});

// loadSharedFlow() frames a link and then hands the integrator's token to that frame, so the link
// must name the widget's own origin. The tenant hand-off page reads it from its query string
// (`?link=`), which anyone can write.

/** Record every iframe the SDK creates, so a refused link can be shown to have framed nothing. */
function trackFrames() {
  const frames = [];
  document.createElement = () => {
    const f = fakeFrame();
    frames.push(f);
    return f;
  };
  return frames;
}

test("loadSharedFlow frames a link on the widget origin and sends the token only there", () => {
  const frames = trackFrames();
  const sdk = new CustomDomain();
  sdk.loadSharedFlow(`${WIDGET}/share/tok_abc`, { applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  assert.equal(frames.length, 1);
  assert.equal(frames[0].src, `${WIDGET}/share/tok_abc`);
  const payload = initPayload();
  assert.equal(payload.token, "tok");
  sdk.close();
});

test("loadSharedFlow resolves a relative link against the widget origin", () => {
  const frames = trackFrames();
  const sdk = new CustomDomain();
  sdk.loadSharedFlow("/share/tok_abc", { applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  assert.equal(frames[0].src, `${WIDGET}/share/tok_abc`);
  sdk.close();
});

test("loadSharedFlow refuses a link on another origin and never frames it or sends it the token", () => {
  const frames = trackFrames();
  const sdk = new CustomDomain();
  const attacker = "https://evil.test";
  assert.throws(
    () => sdk.loadSharedFlow(`${attacker}/x`, { applicationId: "app_1", token: "tok", widgetBase: WIDGET }),
    (err) => err.name === "CustomDomainError"
  );
  assert.equal(frames.length, 0, "a refused link was framed");
  // Even if that origin posts `ready`, nothing is listening for it.
  window.dispatchEvent(new MessageEvent("message", { data: { type: "customdomain:ready" }, origin: attacker }));
  assert.equal(posted.length, 0, "the token was posted to a refused link");
});

test("loadSharedFlow refuses lookalike origins, a downgrade to http and non-web schemes", () => {
  const frames = trackFrames();
  const sdk = new CustomDomain();
  const cfg = { applicationId: "app_1", token: "tok", widgetBase: WIDGET };
  for (const bad of [
    "https://widget.test.evil.test/share/x",
    "https://widget.test@evil.test/share/x",
    "https://evil.test/https://widget.test/share/x",
    "http://widget.test/share/x",
    "//evil.test/share/x",
    "javascript:alert(1)",
    "data:text/html,<script>1</script>",
    "blob:https://widget.test/00000000-0000-0000-0000-000000000000",
  ]) {
    assert.throws(() => sdk.loadSharedFlow(bad, cfg), (err) => err.name === "CustomDomainError", bad);
  }
  assert.equal(frames.length, 0);
});

test("loadSharedFlow refuses a missing link or one that is not a URL with InvalidLinkError", () => {
  const frames = trackFrames();
  const sdk = new CustomDomain();
  const cfg = { applicationId: "app_1", token: "tok", widgetBase: WIDGET };
  // `null` is what URLSearchParams.get("link") returns when the page was opened without one.
  for (const bad of [null, undefined, "", 42, "https://", "//", "http://[", "https://exa mple.test/x"]) {
    assert.throws(
      () => sdk.loadSharedFlow(bad, cfg),
      (err) => err.name === "CustomDomainError" && err.code === "InvalidLinkError",
      String(bad)
    );
  }
  assert.equal(frames.length, 0);
  // The same code for a well formed link on another origin.
  assert.throws(
    () => sdk.loadSharedFlow("https://evil.test/x", cfg),
    (err) => err.name === "CustomDomainError" && err.code === "InvalidLinkError"
  );
  window.dispatchEvent(new MessageEvent("message", { data: { type: "customdomain:ready" }, origin: WIDGET }));
  assert.equal(posted.length, 0, "the token was posted after a refused link");
});

test("loadSharedFlow checks against the hosted widget origin when no widgetBase is given", () => {
  const frames = trackFrames();
  const sdk = new CustomDomain();
  assert.throws(() => sdk.loadSharedFlow("https://evil.test/share/x", { token: "tok" }), (err) => err.name === "CustomDomainError");
  assert.equal(frames.length, 0);
  sdk.loadSharedFlow("https://app.customdomain.ai/share/x", { token: "tok" });
  assert.equal(frames[0].src, "https://app.customdomain.ai/share/x");
  sdk.close();
});

test("a refused loadSharedFlow leaves the modal that is already open running", () => {
  const frames = trackFrames();
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  assert.throws(() => sdk.loadSharedFlow("https://evil.test/x", { widgetBase: WIDGET }), (err) => err.name === "CustomDomainError");
  assert.equal(frames[0].parentNode, document.body, "the open modal was torn down by a refused link");
  sdk.close();
});

// getToken(ctx): when the widget's token expires, or is not bound to the domain the end user typed,
// it posts `customdomain:token-expired` with `{ domain, reason }`. The SDK hands the host a
// TokenRequest built from that payload and posts the answer back to the frame as `customdomain:token`.

/** Let the SDK's promise chain around getToken settle (it runs in microtasks). */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** The `customdomain:token` answers the SDK has posted into the widget frame, with where they went. */
const tokenAnswers = () =>
  posted.filter((p) => p.message.type === "customdomain:token").map((p) => ({ payload: p.message.payload, targetOrigin: p.targetOrigin }));

/** Open with a getToken that records its arguments, then deliver one token-expired message. */
async function askForToken(payload, getToken) {
  const calls = [];
  const sdk = new CustomDomain();
  sdk.open({
    applicationId: "app_1",
    token: "tok",
    widgetBase: WIDGET,
    getToken: (...args) => {
      calls.push(args);
      return getToken ? getToken(...args) : "fresh";
    },
  });
  initPayload();
  fromWidget("customdomain:token-expired", payload);
  await settle();
  sdk.close();
  return calls;
}

test("a token-expired message with a domain and reason \"bind\" calls getToken with that object and posts its token back", async () => {
  const calls = await askForToken({ domain: "shop.example.com", reason: "bind" }, () => "tok_bound");
  assert.deepEqual(calls, [[{ domain: "shop.example.com", reason: "bind" }]]);
  assert.deepEqual(tokenAnswers(), [{ payload: { token: "tok_bound" }, targetOrigin: WIDGET }]);
});

test("a getToken that returns a promise is awaited, and reason \"expired\" is passed with its domain", async () => {
  const calls = await askForToken({ domain: "acme.com", reason: "expired" }, async () => "tok_later");
  assert.deepEqual(calls, [[{ domain: "acme.com", reason: "expired" }]]);
  assert.deepEqual(tokenAnswers(), [{ payload: { token: "tok_later" }, targetOrigin: WIDGET }]);
});

test("an empty payload, as the older hosted widget sends, asks for reason \"expired\" and names no domain", async () => {
  const calls = await askForToken({});
  assert.deepEqual(calls, [[{ reason: "expired" }]]);
  assert.equal("domain" in calls[0][0], false, "the request carries a domain key with nothing in it");
  assert.deepEqual(tokenAnswers(), [{ payload: { token: "fresh" }, targetOrigin: WIDGET }]);
});

test("a malformed token-expired payload asks for reason \"expired\" and names no domain", async () => {
  for (const bad of [
    undefined,
    null,
    "shop.example.com",
    42,
    true,
    [],
    ["shop.example.com"],
    { domain: 42, reason: 7 },
    { domain: { host: "shop.example.com" }, reason: { value: "bind" } },
    { domain: ["shop.example.com"], reason: null },
    { domain: null, reason: "BIND" },
    { reason: "rebind" },
    { domain: "", reason: "" },
  ]) {
    posted = [];
    const calls = await askForToken(bad);
    assert.deepEqual(calls, [[{ reason: "expired" }]], JSON.stringify(bad) ?? String(bad));
    assert.equal(tokenAnswers().length, 1, "the host's token was not posted back");
  }
});

test("a domain of 253 characters is passed and one of 254 is dropped, keeping the reason", async () => {
  const longest = `${"a".repeat(241)}.example.com`;
  assert.equal(longest.length, 253);
  assert.deepEqual(await askForToken({ domain: longest, reason: "bind" }), [[{ domain: longest, reason: "bind" }]]);

  const tooLong = `${"a".repeat(242)}.example.com`;
  assert.equal(tooLong.length, 254);
  posted = [];
  const calls = await askForToken({ domain: tooLong, reason: "bind" });
  assert.deepEqual(calls, [[{ reason: "bind" }]]);
  assert.equal("domain" in calls[0][0], false);
  assert.equal(tokenAnswers().length, 1, "the host's token was not posted back");
});

test("a getToken that takes no argument still answers, whatever the widget sent", async () => {
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET, getToken: () => "tok_zero" });
  initPayload();
  fromWidget("customdomain:token-expired", { domain: "shop.example.com", reason: "bind" });
  await settle();
  fromWidget("customdomain:token-expired", {});
  await settle();
  assert.deepEqual(tokenAnswers(), [
    { payload: { token: "tok_zero" }, targetOrigin: WIDGET },
    { payload: { token: "tok_zero" }, targetOrigin: WIDGET },
  ]);
  sdk.close();
});

test("without a getToken the widget is told there is no token, and open() says it cannot refresh", async () => {
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  assert.equal(initPayload().config.canRefreshToken, false);
  fromWidget("customdomain:token-expired", { domain: "shop.example.com", reason: "bind" });
  await settle();
  assert.deepEqual(tokenAnswers(), [{ payload: { token: null }, targetOrigin: WIDGET }]);
  sdk.close();
});

test("a getToken that throws, rejects or returns no string answers null", async () => {
  for (const getToken of [
    () => {
      throw new Error("boom");
    },
    () => Promise.reject(new Error("boom")),
    () => "",
    () => undefined,
    () => 42,
  ]) {
    posted = [];
    await askForToken({ domain: "shop.example.com", reason: "bind" }, getToken);
    assert.deepEqual(tokenAnswers(), [{ payload: { token: null }, targetOrigin: WIDGET }], String(getToken));
  }
});

test("a payload that throws when it is read still gets a reply, and the next message is still handled", async () => {
  const throwing = () => {
    throw new Error("hostile getter");
  };
  for (const payload of [
    Object.defineProperty({ reason: "bind" }, "domain", { enumerable: true, get: throwing }),
    Object.defineProperty({ domain: "shop.example.com" }, "reason", { enumerable: true, get: throwing }),
    new Proxy({}, { get: throwing }),
  ]) {
    posted = [];
    const calls = [];
    const sdk = new CustomDomain();
    sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET, getToken: (...a) => (calls.push(a), "tok_next") });
    initPayload();
    fromWidget("customdomain:token-expired", payload);
    await settle();
    // The widget waits for exactly one answer. A token (the request was readable after all) or null (it
    // was not) both let it go on; no answer would leave it waiting for a token that never comes.
    const answers = tokenAnswers();
    assert.equal(answers.length, 1, "the widget got no answer to its token request");
    assert.ok(answers[0].payload.token === null || typeof answers[0].payload.token === "string");
    assert.equal(answers[0].targetOrigin, WIDGET);
    assert.ok(calls.length <= 1);

    // The listener is still there for the next, well formed, request.
    fromWidget("customdomain:token-expired", { domain: "shop.example.com", reason: "bind" });
    await settle();
    assert.deepEqual(tokenAnswers().at(-1), { payload: { token: "tok_next" }, targetOrigin: WIDGET });
    assert.deepEqual(calls.at(-1), [{ domain: "shop.example.com", reason: "bind" }]);
    sdk.close();
  }
});

test("a token-expired message from another origin is ignored", async () => {
  const calls = [];
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET, getToken: (...a) => (calls.push(a), "stolen") });
  initPayload();
  window.dispatchEvent(
    messageEvent({
      data: { type: "customdomain:token-expired", payload: { domain: "shop.example.com", reason: "bind" } },
      origin: "https://elsewhere.test",
    })
  );
  await settle();
  assert.deepEqual(calls, []);
  assert.deepEqual(tokenAnswers(), []);
  sdk.close();
});

test("open({ askEndUserEmail: false }) hands false to the widget so it hides the email box", () => {
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET, askEndUserEmail: false });
  const payload = initPayload();
  assert.equal(payload.config.askEndUserEmail, false);
  sdk.close();
});

test("open() without askEndUserEmail leaves it undefined: the application's setting decides", () => {
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  const payload = initPayload();
  assert.equal(payload.config.askEndUserEmail, undefined);
  sdk.close();
});

// SDK correctness.

/** A fetch stand-in answering one monitor:check with the given observed values for one record. */
function monitorFetch(observed) {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ domain: "example.com", drift: false, records: [{ subdomain: "", type: "TXT", observed }] }),
  });
}

async function txtMatches(expected, observed) {
  monitorFetch(observed);
  const r = await new CustomDomain().checkRecords("example.com", {
    token: "tok",
    dnsRecords: [{ type: "TXT", host: "example.com", value: expected }],
  });
  return r.records[0].ok;
}

test("checkRecords: an observed value that merely CONTAINS the expected one is not a match", async () => {
  assert.equal(await txtMatches("v=verify1", ["v=verify1-and-something-else"]), false);
  assert.equal(await txtMatches("abc123", ["xxabc123"]), false);
});

test("checkRecords: TXT quotes, chunks and whitespace are normalized, case is kept", async () => {
  assert.equal(await txtMatches("v=spf1 include:a.test ~all", ['"v=spf1  include:a.test   ~all"']), true);
  assert.equal(await txtMatches("abcdef", ['"abc" "def"']), true);
  assert.equal(await txtMatches("AbC", ["abc"]), false);
});

test("checkRecords: host names compare lower case with the trailing dot removed", async () => {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      domain: "example.com",
      drift: false,
      records: [{ subdomain: "www", type: "CNAME", observed: ["Edge.CustomDomain.Test."] }],
    }),
  });
  const sdk = new CustomDomain();
  const ok = await sdk.checkRecords("example.com", {
    token: "tok",
    dnsRecords: [{ type: "CNAME", host: "www.example.com", value: "edge.customdomain.test" }],
  });
  assert.equal(ok.records[0].ok, true);
  const longer = await sdk.checkRecords("example.com", {
    token: "tok",
    dnsRecords: [{ type: "CNAME", host: "www.example.com", value: "customdomain.test" }],
  });
  assert.equal(longer.records[0].ok, false);
});

test("checkRecords: an MX record written with a separate priority matches the API's '<priority> <host>' value", async () => {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ domain: "example.com", drift: false, records: [{ subdomain: "", type: "MX", observed: ["10 Mail.Example.com."] }] }),
  });
  const sdk = new CustomDomain();
  const check = async (rec) =>
    (await sdk.checkRecords("example.com", { token: "tok", dnsRecords: [{ type: "MX", host: "example.com", ...rec }] })).records[0];
  const ok = await check({ value: "mail.example.com", priority: 10 });
  assert.equal(ok.ok, true);
  assert.equal((await check({ value: "10 mail.example.com" })).ok, true, "a value that carries its priority still matches");
  assert.equal((await check({ value: "mail.example.com" })).ok, true, "no priority given: the host alone matches");
  assert.equal((await check({ value: "mail.example.com", priority: 20 })).ok, false, "a different priority is not the record");
  assert.equal((await check({ value: "other.example.com", priority: 10 })).ok, false, "a different host is not the record");
  const r = await sdk.checkRecords("example.com", {
    token: "tok",
    dnsRecords: [{ type: "MX", host: "example.com", value: "mail.example.com", priority: 10 }],
  });
  assert.equal(r.inSync, true);
  assert.equal(r.records[0].ok, true, "ok and inSync agree");
});

test("an HTTP 428 becomes a ChallengeRequiredError carrying the challenge", async () => {
  const challenge = { value: "abc", bits: 18, expires_at: "2026-01-01T00:00:00Z" };
  globalThis.fetch = async () => ({
    ok: false,
    status: 428,
    statusText: "Precondition Required",
    json: async () => ({ code: "challenge_required", title: "solve the challenge", challenge }),
  });
  await assert.rejects(
    () => new CustomDomain().checkDomain("example.com", { token: "tok" }),
    (err) => {
      assert.ok(err instanceof ChallengeRequiredError);
      assert.ok(err instanceof CustomDomainError);
      assert.equal(err.name, "ChallengeRequiredError");
      assert.equal(err.code, "challenge_required");
      assert.equal(err.status, 428);
      assert.deepEqual(err.challenge, { value: "abc", bits: 18, expiresAt: "2026-01-01T00:00:00Z" });
      return true;
    }
  );
});

test("another 4xx stays a plain CustomDomainError", async () => {
  globalThis.fetch = async () => ({
    ok: false,
    status: 403,
    statusText: "Forbidden",
    json: async () => ({ code: "forbidden", title: "no" }),
  });
  await assert.rejects(
    () => new CustomDomain().checkDomain("example.com", { token: "tok" }),
    (err) => err instanceof CustomDomainError && !(err instanceof ChallengeRequiredError) && err.status === 403
  );
});

// Built from parts so the repo's secret scanner has no key-shaped literal to flag.
const FAKE_BODY = "x".repeat(8);
for (const key of ["cd_" + "live_" + FAKE_BODY, "cd_" + "test_" + FAKE_BODY, "sk_" + "live_" + FAKE_BODY, "sk_" + "test_" + FAKE_BODY]) {
  test(`a secret key (${key.slice(0, 8)}) in a browser throws before any network call`, async () => {
    let fetched = 0;
    globalThis.fetch = async () => {
      fetched++;
      throw new Error("fetch must not be called");
    };
    const sdk = new CustomDomain();
    const refused = (err) => err instanceof CustomDomainError && err.code === "secret_key_in_browser" && !err.message.includes(key);
    await assert.rejects(() => sdk.checkDomain("example.com", { token: key }), refused);
    await assert.rejects(() => sdk.checkRecords("example.com", { token: key, dnsRecords: [] }), refused);
    assert.throws(() => sdk.open({ applicationId: "app_1", token: key, widgetBase: WIDGET }), refused);
    assert.equal(fetched, 0);
    assert.equal(posted.length, 0);
  });
}

test("a secret key is allowed server side (no window) and a widget token is never refused", async () => {
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ domain: "example.com" }) });
  const sdk = new CustomDomain();
  await sdk.checkDomain("example.com", { token: "eyJhbGciOi.payload.sig" });
  delete globalThis.window;
  await sdk.checkDomain("example.com", { token: "cd_" + "live_" + FAKE_BODY });
});

// A same tab sign in returns the person to the host page with ?resume=<token>. The widget in its frame cannot read that
// address, so open() hands the token over (customdomain:app-return) once the widget runs, and takes it out of the address.
const RESUME = "abcDEF0123456789._~-xyz";

/** A page address the stand-in window reports, with a history that follows replaceState. */
function pageAt(href) {
  const page = { href, replaced: [] };
  window.location = page;
  window.history = {
    state: { keep: 1 },
    replaceState(_state, _title, url) {
      page.replaced.push(url);
      page.href = new URL(url, page.href).href;
    },
  };
  return page;
}

const returns = () => posted.filter((p) => p.message.type === "customdomain:app-return");

test("a page with ?resume= hands the token to the widget after init and strips it from the address", () => {
  const page = pageAt(`https://host.test/connect?plan=pro&resume=${RESUME}#top`);
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  initPayload();
  assert.equal(returns().length, 0, "nothing is sent before the widget is running");
  assert.ok(page.href.includes("resume="), "the address is kept until the token is sent");
  fromWidget("customdomain:step", { step: "ENTER_DOMAIN" });
  assert.equal(returns().length, 1);
  assert.deepEqual(returns()[0].message.payload, { resume: RESUME });
  assert.equal(returns()[0].targetOrigin, WIDGET);
  assert.ok(posted.findIndex((p) => p.message.type === "customdomain:init") < posted.indexOf(returns()[0]));
  assert.equal(page.href, "https://host.test/connect?plan=pro#top");
  assert.equal(window.history.state.keep, 1);
  fromWidget("customdomain:step", { step: "DOMAIN_ANALYSIS" });
  assert.equal(returns().length, 1, "the token goes once");
  sdk.close();
});

test("a malformed or missing ?resume= sends nothing and leaves the address alone", () => {
  for (const href of [
    "https://host.test/connect?resume=short",
    `https://host.test/connect?resume=${encodeURIComponent("<script>alert(1)</script>")}`,
    "https://host.test/connect",
  ]) {
    posted = [];
    const page = pageAt(href);
    const sdk = new CustomDomain();
    sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
    initPayload();
    fromWidget("customdomain:step", { step: "ENTER_DOMAIN" });
    assert.equal(returns().length, 0, href);
    assert.deepEqual(page.replaced, [], href);
    sdk.close();
  }
});

test("a page with no address of its own opens as before", () => {
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  initPayload();
  fromWidget("customdomain:step", { step: "ENTER_DOMAIN" });
  assert.equal(returns().length, 0);
  sdk.close();
});

test("a step from another origin does not trigger the hand over", () => {
  pageAt(`https://host.test/connect?resume=${RESUME}`);
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  initPayload();
  window.dispatchEvent(new MessageEvent("message", { data: { type: "customdomain:step", payload: { step: "ENTER_DOMAIN" } }, origin: "https://evil.test" }));
  assert.equal(returns().length, 0);
  sdk.close();
});
