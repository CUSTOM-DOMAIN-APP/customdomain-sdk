// Protocol parity tests for customdomain-js, run against the BUILT bundle (dist/index.js) like sdk.test.mjs.
//
// protocol/protocol.json is the pinned copy of the widget's own message list. These tests read it and check that the
// SDK carries every entry: each message the widget posts to its host reaches the host as a window event (and, for the
// four navigation events, as a callback), and each message a host sends the widget can be sent from the SDK. A new
// entry in the file that the SDK does not carry fails here, so the file cannot be refreshed without the code.
// Also covers two widgets on one page (a message answers only its own frame), the capabilities message, the
// protocol number in init, and the host side appReturn() and back().
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CustomDomain } from "../dist/index.js";

const protocol = JSON.parse(readFileSync(new URL("../protocol/protocol.json", import.meta.url), "utf8"));
const WIDGET = "https://widget.test";
const RESUME = "abcDEF0123456789._~-xyz";

let frames; // every iframe the SDK created, in order, each with its own window and the messages posted into it
let seen; // window CustomEvents by name

function messageEvent(init, source) {
  const e = new MessageEvent("message", init);
  Object.defineProperty(e, "source", { value: source });
  return e;
}

function newFrame() {
  const win = {
    posted: [],
    postMessage(message, targetOrigin) {
      win.posted.push({ message, targetOrigin });
    },
  };
  return {
    style: {},
    parentNode: null,
    setAttribute() {},
    contentWindow: win,
  };
}

beforeEach(() => {
  frames = [];
  seen = [];
  const win = new EventTarget();
  for (const name of Object.keys(protocol.events)) {
    win.addEventListener(name, (e) => seen.push({ name, detail: e.detail }));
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
  globalThis.document = {
    body,
    createElement: () => {
      const f = newFrame();
      frames.push(f);
      return f;
    },
    querySelector: () => null,
  };
});

afterEach(() => {
  delete globalThis.window;
  delete globalThis.document;
});

/** Deliver a message as the widget in frame `i` would. */
function fromWidget(type, payload, i = frames.length - 1) {
  window.dispatchEvent(messageEvent({ data: { type, payload }, origin: WIDGET }, frames[i].contentWindow));
}

const sentTo = (i, type) => frames[i].contentWindow.posted.filter((p) => p.message.type === type);

/** A sample payload for an events entry: every key it lists, with a plausible value. */
function samplePayload(type) {
  const out = {};
  for (const key of Object.keys(protocol.events[type].payload || {})) out[key] = key === "step" ? "ENTER_DOMAIN" : "x";
  return out;
}

test("every message the widget posts reaches the host as a window event", () => {
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  // ready answers with init, token-expired answers with token (null here, no getToken); neither is a host event.
  const answered = new Set(["customdomain:ready", "customdomain:token-expired"]);
  // close tears the widget down, so it goes last.
  const types = Object.keys(protocol.events).sort((x, y) => Number(x === "customdomain:close") - Number(y === "customdomain:close"));
  for (const type of types) {
    if (answered.has(type)) continue;
    const before = seen.length;
    fromWidget(type, samplePayload(type));
    assert.equal(seen.length, before + 1, `${type} reached the host as a window event`);
    assert.equal(seen[seen.length - 1].name, type);
  }
  sdk.close();
});

test("open-url, pane, review and resume reach their callbacks with the widget's payload", () => {
  const sdk = new CustomDomain();
  const got = {};
  sdk.open({
    applicationId: "app_1",
    token: "tok",
    widgetBase: WIDGET,
    onOpenUrl: (d) => (got.openUrl = d),
    onPane: (d) => (got.pane = d),
    onReview: (d) => (got.review = d),
    onResume: (d) => (got.resume = d),
  });
  const payloads = {
    "customdomain:open-url": { url: "https://auth.test/x", kind: "signin", presentation: "sheet", provider: "godaddy" },
    "customdomain:pane": { pane: "records", step: "DOMAIN_SETUP", domain: "acme.com", presentation: "sheet" },
    "customdomain:review": { domain: "acme.com", add: 3, replace: 1, www: true },
    "customdomain:resume": { domain: "acme.com", presentation: "sheet" },
  };
  for (const [type, p] of Object.entries(payloads)) fromWidget(type, p);
  assert.deepEqual(got, {
    openUrl: payloads["customdomain:open-url"],
    pane: payloads["customdomain:pane"],
    review: payloads["customdomain:review"],
    resume: payloads["customdomain:resume"],
  });
  sdk.close();
});

test("init carries the protocol number the pinned file names", () => {
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  fromWidget("customdomain:ready", { protocol: 1, minProtocol: 1 });
  const init = sentTo(0, "customdomain:init");
  assert.equal(init.length, 1);
  assert.equal(init[0].message.payload.protocol, protocol.version);
  sdk.close();
});

test("capabilities follow init: openUrl only when onOpenUrl is set, fetchToken only with getToken", () => {
  const plain = new CustomDomain();
  plain.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  fromWidget("customdomain:ready");
  plain.close();
  const opted = new CustomDomain();
  opted.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET, onOpenUrl() {}, getToken: () => "t" });
  fromWidget("customdomain:ready");
  opted.close();
  assert.deepEqual(sentTo(0, "customdomain:capabilities").map((p) => p.message.payload), [{ openUrl: false, fetchToken: false }]);
  assert.deepEqual(sentTo(1, "customdomain:capabilities").map((p) => p.message.payload), [{ openUrl: true, fetchToken: true }]);
  assert.equal(sentTo(0, "customdomain:capabilities")[0].targetOrigin, WIDGET);
  // Capabilities come after init, so the widget has pinned its host before it reads them.
  const order = frames[1].contentWindow.posted.map((p) => p.message.type);
  assert.deepEqual(order, ["customdomain:init", "customdomain:capabilities"]);
});

test("appReturn() and back() post to the open widget only, and appReturn() refuses a malformed token", () => {
  const sdk = new CustomDomain();
  assert.equal(sdk.appReturn(RESUME), false, "no widget open");
  assert.equal(sdk.back(), false, "no widget open");
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  assert.equal(sdk.appReturn("short"), false);
  assert.equal(sdk.appReturn(RESUME), true);
  assert.equal(sdk.back(), true);
  const ret = sentTo(0, "customdomain:app-return");
  assert.deepEqual(ret.map((p) => p.message.payload), [{ resume: RESUME }]);
  assert.equal(ret[0].targetOrigin, WIDGET);
  assert.equal(sentTo(0, "customdomain:back").length, 1);
  sdk.close();
  assert.equal(sdk.back(), false, "closed");
});

test("two widgets on one page: a message from one frame is not taken for the other", () => {
  const a = new CustomDomain();
  const b = new CustomDomain();
  const gotA = [];
  const gotB = [];
  a.open({ applicationId: "app_a", token: "tok", widgetBase: WIDGET, onSuccess: (r) => gotA.push(r), onOpenUrl: (d) => gotA.push(d) });
  b.open({ applicationId: "app_b", token: "tok", widgetBase: WIDGET, onSuccess: (r) => gotB.push(r), onOpenUrl: (d) => gotB.push(d) });
  assert.equal(frames.length, 2);
  // Both frames share the widget origin. Only each frame's own window answers for it.
  fromWidget("customdomain:success", { jobId: "job_b", domain: "b.com" }, 1);
  fromWidget("customdomain:open-url", { url: "https://auth.test/b", presentation: "sheet", provider: "p" }, 1);
  assert.equal(gotA.length, 0, "the first widget heard nothing from the second");
  // The second widget hears its own frame.
  assert.equal(gotB.length, 2);
  b.close();
  a.close();
});

test("a reply to token-expired goes to the frame that asked", () => {
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET, getToken: () => "fresh" });
  const other = newFrame();
  // Another window on the widget's origin asks for a token: not answered.
  window.dispatchEvent(messageEvent({ data: { type: "customdomain:token-expired", payload: {} }, origin: WIDGET }, other.contentWindow));
  assert.equal(sentTo(0, "customdomain:token").length, 0);
  assert.equal(other.contentWindow.posted.length, 0);
  sdk.close();
});

test("a page with ?resume= forwards it as app-return and appReturn() sends the same message", () => {
  const page = { href: `https://host.test/connect?resume=${RESUME}`, replaced: [] };
  window.location = page;
  window.history = {
    state: null,
    replaceState(_s, _t, url) {
      page.replaced.push(url);
    },
  };
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET });
  fromWidget("customdomain:ready");
  assert.equal(sentTo(0, "customdomain:app-return").length, 0, "not before the widget runs");
  fromWidget("customdomain:step", { step: "ENTER_DOMAIN" });
  assert.deepEqual(sentTo(0, "customdomain:app-return").map((p) => p.message.payload), [{ resume: RESUME }]);
  assert.deepEqual(page.replaced, ["/connect"]);
  sdk.close();
});

test("every message a host sends the widget is sent by the SDK, bar the two the SDK never sends", () => {
  // oauth is posted by the control plane's finish page, and preview by the console; neither is a host message.
  const notFromTheSdk = new Set(["customdomain:oauth", "customdomain:preview"]);
  const sdk = new CustomDomain();
  sdk.open({ applicationId: "app_1", token: "tok", widgetBase: WIDGET, getToken: () => "fresh" });
  fromWidget("customdomain:ready");
  sdk.appReturn(RESUME);
  sdk.back();
  fromWidget("customdomain:token-expired", {});
  return new Promise((resolve) => setTimeout(resolve, 0)).then(() => {
    const sent = new Set(frames[0].contentWindow.posted.map((p) => p.message.type));
    for (const type of Object.keys(protocol.inbound)) {
      if (notFromTheSdk.has(type)) continue;
      assert.ok(sent.has(type), `the SDK sends ${type}`);
    }
    sdk.close();
  });
});
