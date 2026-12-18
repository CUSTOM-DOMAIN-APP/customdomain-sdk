// Webhook verify helper (customdomain-js/webhooks), run against the BUILT files (dist/). `pnpm -r build` first.
// Signing here is written out independently of the helper, from the scheme the API documents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { verifyWebhook, WebhookVerificationError, DEFAULT_WEBHOOK_TOLERANCE_SECONDS } from "../dist/webhooks.js";
import * as cjs from "../dist/webhooks.cjs";

// Fake secrets, built from parts so no scanner mistakes them for real ones.
const SECRET = ["wh", "sec", "_", "test", "_", "fake", "_", "secret"].join("");
const OLD_SECRET = ["wh", "sec", "_", "test", "_", "fake", "_", "older"].join("");
const OTHER_SECRET = ["wh", "sec", "_", "test", "_", "fake", "_", "other"].join("");
const NOW = 1_700_000_000;
const NOW_MS = NOW * 1000;
const BODY = '{"id":"evt_1","type":"webhook.test"}';

const sign = (secret, ts, body) => "sha256=" + createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");

const SETS = {
  customdomain: { sig: "CustomDomain-Signature", ts: "CustomDomain-Timestamp", id: "CustomDomain-Event-Id" },
  "x-je": { sig: "X-JE-Signature", ts: "X-JE-Timestamp", id: "X-JE-Event-Id" },
  "justeasy-v3": { sig: "JustEasy-Signature-V3", ts: "JustEasy-Timestamp", id: "X-JE-Event-Id" },
};
const headersFor = (set, signature, ts = NOW) => ({ [SETS[set].sig]: signature, [SETS[set].ts]: String(ts), [SETS[set].id]: "evt_1" });
const check = (over = {}) => verifyWebhook({ secret: SECRET, headers: headersFor("customdomain", sign(SECRET, NOW, BODY)), body: BODY, now: NOW_MS, ...over });
const refuses = (code, fn) =>
  assert.throws(fn, (e) => e instanceof WebhookVerificationError && e.code === code, `expected ${code}`);

test("matches a signature computed outside the helper (known answer)", () => {
  assert.equal(sign(SECRET, NOW, BODY), "sha256=972b64cc8c4e7fe83cce5b18d240f942bbbf309d2aa6d1649e8f5d132d233941");
  assert.equal(check().timestamp, NOW);
});

for (const set of Object.keys(SETS)) {
  test(`a signed sample passes with the ${set} header set`, () => {
    const out = verifyWebhook({ secret: SECRET, headers: headersFor(set, sign(SECRET, NOW, BODY)), body: BODY, now: NOW_MS });
    assert.equal(out.headerSet, set);
    assert.equal(out.timestamp, NOW);
    assert.equal(out.eventId, "evt_1");
    assert.equal(out.secretIndex, 0);
  });
}

test("header names are matched without regard to case, and Node-style lowercase headers work", () => {
  const lower = { "customdomain-signature": sign(SECRET, NOW, BODY), "customdomain-timestamp": String(NOW) };
  assert.equal(check({ headers: lower }).headerSet, "customdomain");
  const web = new Headers(headersFor("x-je", sign(SECRET, NOW, BODY)));
  assert.equal(check({ headers: web }).headerSet, "x-je");
});

test("a Buffer body (the raw bytes) passes, and multibyte text is signed as UTF-8", () => {
  assert.equal(check({ body: Buffer.from(BODY) }).timestamp, NOW);
  const body = '{"domain":"bücher.example"}';
  const headers = headersFor("customdomain", sign(SECRET, NOW, body));
  assert.equal(verifyWebhook({ secret: SECRET, headers, body, now: NOW_MS }).timestamp, NOW);
  assert.equal(verifyWebhook({ secret: SECRET, headers, body: Buffer.from(body, "utf8"), now: NOW_MS }).timestamp, NOW);
});

test("an altered body is refused, even by one byte or by re-serializing", () => {
  refuses("signature_mismatch", () => check({ body: BODY.replace("evt_1", "evt_2") }));
  refuses("signature_mismatch", () => check({ body: BODY + " " }));
  refuses("signature_mismatch", () => check({ body: JSON.stringify(JSON.parse(BODY), null, 2) }));
});

test("an altered timestamp is refused, because the timestamp is signed", () => {
  const headers = headersFor("customdomain", sign(SECRET, NOW, BODY), NOW + 1);
  refuses("signature_mismatch", () => check({ headers }));
});

test("a wrong secret is refused", () => {
  refuses("signature_mismatch", () => check({ secret: OTHER_SECRET }));
});

test("a stale or future timestamp is refused, and the edge of the window passes", () => {
  const at = (ts) => headersFor("customdomain", sign(SECRET, ts, BODY), ts);
  assert.equal(DEFAULT_WEBHOOK_TOLERANCE_SECONDS, 300);
  refuses("timestamp_outside_tolerance", () => check({ headers: at(NOW - 301) }));
  refuses("timestamp_outside_tolerance", () => check({ headers: at(NOW + 301) }));
  assert.equal(check({ headers: at(NOW - 300) }).timestamp, NOW - 300);
  assert.equal(check({ headers: at(NOW + 300) }).timestamp, NOW + 300);
  // A correct signature does not rescue a stale delivery (a replay).
  refuses("timestamp_outside_tolerance", () => check({ headers: at(NOW - 3600) }));
  // The window can be widened or narrowed.
  assert.equal(check({ headers: at(NOW - 3600), toleranceSeconds: 7200 }).timestamp, NOW - 3600);
  refuses("timestamp_outside_tolerance", () => check({ headers: at(NOW - 20), toleranceSeconds: 10 }));
  assert.throws(() => check({ toleranceSeconds: 0 }), RangeError);
  assert.throws(() => check({ toleranceSeconds: Number.NaN }), RangeError);
});

test("the clock defaults to now and accepts a Date", () => {
  const ts = Math.floor(Date.now() / 1000);
  const headers = headersFor("customdomain", sign(SECRET, ts, BODY), ts);
  assert.equal(verifyWebhook({ secret: SECRET, headers, body: BODY }).timestamp, ts);
  assert.equal(verifyWebhook({ secret: SECRET, headers, body: BODY, now: new Date(ts * 1000) }).timestamp, ts);
});

test("during a rotation a header with two signatures passes under either secret", () => {
  const both = `${sign(SECRET, NOW, BODY)},${sign(OLD_SECRET, NOW, BODY)}`;
  for (const set of Object.keys(SETS)) {
    const headers = headersFor(set, both);
    assert.equal(verifyWebhook({ secret: SECRET, headers, body: BODY, now: NOW_MS }).secretIndex, 0);
    assert.equal(verifyWebhook({ secret: OLD_SECRET, headers, body: BODY, now: NOW_MS }).secretIndex, 0);
    assert.equal(verifyWebhook({ secret: [SECRET, OLD_SECRET], headers, body: BODY, now: NOW_MS }).secretIndex, 0);
  }
  // A receiver that holds [new, old] accepts a delivery signed only by the old secret, and says which matched.
  const onlyOld = headersFor("customdomain", sign(OLD_SECRET, NOW, BODY));
  assert.equal(check({ secret: [SECRET, OLD_SECRET], headers: onlyOld }).secretIndex, 1);
  // Spaces after the comma, as a proxy may add them, are fine.
  assert.equal(check({ headers: headersFor("customdomain", both.replace(",", ", ")) }).secretIndex, 0);
  // Neither secret matching is still a refusal.
  refuses("signature_mismatch", () => check({ secret: [OTHER_SECRET], headers: headersFor("customdomain", both) }));
  // An altered body fails for both signatures.
  refuses("signature_mismatch", () => check({ secret: [SECRET, OLD_SECRET], headers: headersFor("customdomain", both), body: BODY + "x" }));
});

// The same cases as services/webhook VerifyAny in the product (sign_rotation_test.go), so this helper and the server
// agree on what a rotation header is: several sha256=<hex> values joined by a comma, the new secret first.
const joined = (secrets, ts = NOW, body = BODY) => secrets.map((s) => sign(s, ts, body)).join(",");

test("rotation, as the server's VerifyAny: a joined header passes for old only, new only and both", () => {
  const headers = headersFor("customdomain", joined([SECRET, OLD_SECRET]));
  const at = NOW_MS + 10_000;
  for (const [name, secret, index] of [
    ["old only", [OLD_SECRET], 0],
    ["new only", [SECRET], 0],
    ["both", [SECRET, OLD_SECRET], 0],
    ["both, old listed first", [OLD_SECRET, SECRET], 0],
    ["single string, old", OLD_SECRET, 0],
  ]) {
    assert.equal(verifyWebhook({ secret, headers, body: BODY, now: at }).secretIndex, index, name);
  }
  refuses("signature_mismatch", () => verifyWebhook({ secret: [OTHER_SECRET], headers, body: BODY, now: at }));
  refuses("missing_secret", () => verifyWebhook({ secret: [], headers, body: BODY, now: at }));
  refuses("missing_secret", () => verifyWebhook({ secret: ["", ""], headers, body: BODY, now: at }));
  refuses("signature_mismatch", () => verifyWebhook({ secret: [SECRET, OLD_SECRET], headers, body: "x", now: at }));
  refuses("timestamp_outside_tolerance", () => verifyWebhook({ secret: [SECRET], headers, body: BODY, now: NOW_MS + 3_600_000 }));
});

test("rotation: a blank slot is skipped and secretIndex is the position in the list the caller passed", () => {
  const onlyNew = headersFor("customdomain", sign(SECRET, NOW, BODY));
  assert.equal(check({ secret: ["", SECRET], headers: onlyNew }).secretIndex, 1);
  const onlyOld = headersFor("customdomain", sign(OLD_SECRET, NOW, BODY));
  assert.equal(check({ secret: [SECRET, "", OLD_SECRET], headers: onlyOld }).secretIndex, 2);
  // Three signatures (a second rotation inside the window) still verify under any one secret.
  const three = headersFor("customdomain", joined([OTHER_SECRET, SECRET, OLD_SECRET]));
  assert.equal(check({ secret: [OLD_SECRET], headers: three }).secretIndex, 0);
});

test("rotation, as the server's VerifyAny: one malformed part fails the whole header, even next to a good one", () => {
  const good = sign(SECRET, NOW, BODY);
  for (const [name, hdr] of [
    ["bad part", good + ",md5=abc"],
    ["empty part", good + ","],
    ["not hex", "sha256=zzzz"],
    ["no prefix", good.slice("sha256=".length)],
    ["empty between", good + ",," + good],
  ]) {
    refuses("malformed_signature", () => check({ headers: headersFor("customdomain", hdr) }));
    assert.ok(name);
  }
  refuses("missing_signature", () => check({ headers: { "CustomDomain-Signature": "  ", "CustomDomain-Timestamp": String(NOW) } }));
});

test("missing and malformed input is refused with a code, never accepted", () => {
  refuses("missing_secret", () => check({ secret: "" }));
  refuses("missing_secret", () => check({ secret: [] }));
  refuses("missing_signature", () => check({ headers: {} }));
  refuses("missing_signature", () => check({ headers: { "CustomDomain-Timestamp": String(NOW) } }));
  refuses("malformed_timestamp", () => check({ headers: { "CustomDomain-Signature": sign(SECRET, NOW, BODY) } }));
  for (const bad of ["abc", "-5", "1.5", "1e9", "0x10"]) {
    refuses("malformed_timestamp", () =>
      check({ headers: { "CustomDomain-Signature": sign(SECRET, NOW, BODY), "CustomDomain-Timestamp": bad } }));
  }
  for (const bad of ["deadbeef", "sha256=", "sha256=zz", "sha256=abc", `sha256=${"0".repeat(64)},nope`]) {
    refuses("malformed_signature", () => check({ headers: headersFor("customdomain", bad) }));
  }
  // A well formed signature of the wrong length is a mismatch, not a crash.
  refuses("signature_mismatch", () => check({ headers: headersFor("customdomain", "sha256=00ff") }));
});

test("an incomplete first set falls through to the next complete one", () => {
  const headers = { "CustomDomain-Signature": "sha256=00", "X-JE-Signature": sign(SECRET, NOW, BODY), "X-JE-Timestamp": String(NOW) };
  assert.equal(check({ headers }).headerSet, "x-je");
});

test("the browser bundles do not contain node:crypto; the webhooks entry point does", () => {
  for (const f of ["index.js", "index.cjs", "customdomain-sdk.js", "store.js", "testing.js", "vue.js", "svelte.js"]) {
    assert.ok(!readFileSync(new URL(`../dist/${f}`, import.meta.url), "utf8").includes("node:crypto"), f);
  }
  assert.ok(readFileSync(new URL("../dist/webhooks.js", import.meta.url), "utf8").includes("node:crypto"));
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(pkg.exports["./webhooks"].import.default.endsWith("webhooks.js"));
  assert.ok(pkg.exports["./webhooks"].require.default.endsWith("webhooks.cjs"));
});

test("the CommonJS build verifies the same way", () => {
  const out = cjs.verifyWebhook({ secret: SECRET, headers: headersFor("customdomain", sign(SECRET, NOW, BODY)), body: BODY, now: NOW_MS });
  assert.equal(out.timestamp, NOW);
});
