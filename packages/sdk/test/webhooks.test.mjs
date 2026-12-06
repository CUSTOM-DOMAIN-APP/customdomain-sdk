// Webhook verify helper (customdomain-js/webhooks), run against the BUILT files (dist/). `pnpm -r build` first.
// Signing here is written out independently of the helper, from the scheme the API documents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { verifyWebhook, verifySignature, WebhookVerificationError, DEFAULT_WEBHOOK_TOLERANCE_SECONDS } from "../dist/webhooks.js";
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

// ---- verifySignature against the API's own vectors ---------------------------------------------------------------
// The cases below are the tables of services/webhook/sign_test.go in the product repo (the signer the API runs),
// case for case: the same secret, bodies, timestamps and clocks, and the refusal each one must end in. The expected
// signatures are written out as constants, computed outside this helper, so a change to the scheme on either side
// shows up here.
const GO_SECRET = ["s3cr3t", "signing", "key"].join("-");
const GO_TS = 1_700_000_000;
const GO = {
  roundtrip: { body: '{"id":"evt_1","domain":"acme.example","type":"domain.added"}', ts: GO_TS, sig: "sha256=6066f3c5269dbba993b12421b002defae6f201918544da299f36aea6816658d8" },
  both: { body: '{"id":"evt_2"}', ts: 1_700_000_500, sig: "sha256=ffa5dff071926b5bec171af32e51a95ce292437bc6e5bb64bc7d8aa8e9f02909" },
  neutral: { body: '{"id":"evt_n"}', ts: 1_700_000_500, sig: "sha256=6b8337eb744e49afaa22964384d431a83972dc4f16e4dff4476fab72b2bc6680" },
  replay: { body: '{"id":"evt_3"}', ts: GO_TS, sig: "sha256=4560af6b515b047d69f13d775177edb7d09ae89c166e9a9b4b4441e985cde0a7" },
  tamper: { body: '{"id":"evt_4","amount":100}', ts: GO_TS, sig: "sha256=e18caf003c2d9aa879da9982e55122f1bb6587f3e2af89017236d84140e52973" },
};
// Go's Verify takes the signature and the timestamp header values; here they travel as the neutral header pair.
const goHeaders = (sig, ts) => ({ "CustomDomain-Signature": sig, "CustomDomain-Timestamp": String(ts) });
// Go passes a window of 0 for "the default"; here that is leaving the tolerance out.
const goVerify = (secret, sig, tsHeader, body, nowSeconds, windowSeconds) =>
  verifySignature(Buffer.from(body, "utf8"), goHeaders(sig, tsHeader), secret, windowSeconds || undefined, nowSeconds * 1000);

test("the vector constants are what the scheme gives for the Go test secret", () => {
  for (const v of Object.values(GO)) assert.equal(sign(GO_SECRET, v.ts, v.body), v.sig);
});

test("Go vector TestSignVerifyRoundtrip: a signed body verifies 30 seconds later", () => {
  const out = goVerify(GO_SECRET, GO.roundtrip.sig, "1700000000", GO.roundtrip.body, GO_TS + 30, 0);
  assert.equal(out.timestamp, GO_TS);
});

test("Go vectors TestSignHeadersEmitsBothSchemes and ...NeutralNames: every header name verifies with the same values", () => {
  for (const v of [GO.both, GO.neutral]) {
    const all = {
      "CustomDomain-Signature": v.sig, "CustomDomain-Timestamp": String(v.ts),
      "X-JE-Signature": v.sig, "X-JE-Timestamp": String(v.ts),
      "JustEasy-Signature-V3": v.sig, "JustEasy-Timestamp": String(v.ts),
    };
    assert.equal(verifySignature(v.body, all, GO_SECRET, undefined, v.ts * 1000).headerSet, "customdomain");
    for (const set of Object.keys(SETS)) {
      const one = { [SETS[set].sig]: v.sig, [SETS[set].ts]: String(v.ts) };
      assert.equal(verifySignature(v.body, one, GO_SECRET, undefined, v.ts * 1000).headerSet, set);
    }
  }
});

test("Go vector TestVerifyReplayWindow: the same eight clocks, the same verdicts", () => {
  const cases = [
    ["in-window-forward", GO_TS + 299, 0, null],
    ["in-window-backward", GO_TS - 299, 0, null],
    ["at-boundary", GO_TS + 300, 0, null],
    ["just-past-window", GO_TS + 301, 0, "timestamp_outside_tolerance"],
    ["stale-replay", GO_TS + 3600, 0, "timestamp_outside_tolerance"],
    ["future-skew", GO_TS - 3600, 0, "timestamp_outside_tolerance"],
    ["custom-tight-window", GO_TS + 11, 10, "timestamp_outside_tolerance"],
    ["custom-tight-window-ok", GO_TS + 9, 10, null],
  ];
  for (const [name, now, window, want] of cases) {
    const run = () => goVerify(GO_SECRET, GO.replay.sig, "1700000000", GO.replay.body, now, window);
    if (want === null) assert.equal(run().timestamp, GO_TS, name);
    else refuses(want, run);
  }
});

test("Go vector TestVerifyTamperRejection: the same nine faults, the same refusals", () => {
  const { body, sig } = GO.tamper;
  const flipLastHex = (s) => s.slice(0, -1) + (s.endsWith("0") ? "1" : "0");
  const cases = [
    ["tampered-body", GO_SECRET, sig, "1700000000", '{"id":"evt_4","amount":999}', "signature_mismatch"],
    ["tampered-timestamp", GO_SECRET, sig, "1700000042", body, "signature_mismatch"],
    ["wrong-secret", "not-the-secret", sig, "1700000000", body, "signature_mismatch"],
    ["flipped-hex-digit", GO_SECRET, flipLastHex(sig), "1700000000", body, "signature_mismatch"],
    ["missing-signature", GO_SECRET, "", "1700000000", body, "missing_signature"],
    ["no-prefix", GO_SECRET, sig.slice("sha256=".length), "1700000000", body, "malformed_signature"],
    ["non-hex-signature", GO_SECRET, "sha256=zzzz", "1700000000", body, "malformed_signature"],
    ["bad-timestamp", GO_SECRET, sig, "not-a-number", body, "malformed_timestamp"],
    ["empty-secret", "", sig, "1700000000", body, "missing_secret"],
  ];
  assert.equal(cases.length, 9);
  for (const [, secret, s, ts, b, want] of cases) {
    refuses(want, () => goVerify(secret, s, ts, b, GO_TS + 10, 0));
  }
  // The untouched delivery of that table verifies, so each refusal above is down to its one fault.
  assert.equal(goVerify(GO_SECRET, sig, "1700000000", body, GO_TS + 10, 0).timestamp, GO_TS);
});

test("verifySignature accepts either of two secrets, in a rotation header or alone", () => {
  const v = GO.roundtrip;
  const older = ["s3cr3t", "signing", "key", "older"].join("-");
  const now = v.ts * 1000;
  // What the API sends while a rotation is open: the new secret's signature first, then the old one's.
  const both = goHeaders(`${sign(GO_SECRET, v.ts, v.body)},${sign(older, v.ts, v.body)}`, v.ts);
  assert.equal(verifySignature(v.body, both, [GO_SECRET, older], undefined, now).secretIndex, 0);
  assert.equal(verifySignature(v.body, both, GO_SECRET, undefined, now).secretIndex, 0);
  assert.equal(verifySignature(v.body, both, older, undefined, now).secretIndex, 0);
  // A receiver holding [new, old] takes a delivery signed by only one of them, whichever it is.
  assert.equal(verifySignature(v.body, goHeaders(v.sig, v.ts), [GO_SECRET, older], undefined, now).secretIndex, 0);
  assert.equal(verifySignature(v.body, goHeaders(sign(older, v.ts, v.body), v.ts), [GO_SECRET, older], undefined, now).secretIndex, 1);
  // Holding two secrets does not open the door to a third, or to a stale delivery.
  refuses("signature_mismatch", () => verifySignature(v.body, goHeaders(sign(OTHER_SECRET, v.ts, v.body), v.ts), [GO_SECRET, older], undefined, now));
  refuses("timestamp_outside_tolerance", () => verifySignature(v.body, both, [GO_SECRET, older], undefined, now + 301_000));
});

test("verifySignature is the same check as verifyWebhook, and the CommonJS build has it", () => {
  const headers = headersFor("customdomain", sign(SECRET, NOW, BODY));
  assert.deepEqual(verifySignature(BODY, headers, SECRET, undefined, NOW_MS), verifyWebhook({ secret: SECRET, headers, body: BODY, now: NOW_MS }));
  assert.deepEqual(cjs.verifySignature(BODY, headers, SECRET, 300, new Date(NOW_MS)), verifySignature(BODY, headers, SECRET, undefined, NOW_MS));
  assert.throws(() => verifySignature(BODY, headers, SECRET, -1, NOW_MS), RangeError);
});
