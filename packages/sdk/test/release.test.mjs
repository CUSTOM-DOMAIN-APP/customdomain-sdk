// Release readiness test: the two published packages and the SDK header agree on one version, and
// CHANGELOG.md has a section for that version, so the GitHub release notes (scripts/release-notes.sh)
// line up when the owner tags. The section is dated, or carries the pending date note until the tag
// is pushed. The expected version is read from package.json, so a version bump needs no edit here.
// Reads source files only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const sdk = JSON.parse(read("../package.json"));
const react = JSON.parse(read("../../react/package.json"));
const changelog = read("../../../CHANGELOG.md");

test("release readiness: sdk, react and SDK_VERSION all say the same version", () => {
  assert.match(sdk.version, /^\d+\.\d+\.\d+$/);
  assert.equal(react.version, sdk.version);
  const m = read("../src/transport.ts").match(/export const SDK_VERSION = "([^"]+)"/);
  assert.ok(m, "SDK_VERSION is exported from src/transport.ts");
  assert.equal(m[1], sdk.version);
});

test("release readiness: CHANGELOG.md has a section for this version, dated or marked as pending its date", () => {
  const esc = sdk.version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const heading = changelog.match(new RegExp("^## \\[" + esc + "\\]( \\((\\d{4})-(\\d{2})-(\\d{2})\\))?$", "m"));
  assert.ok(heading, "CHANGELOG.md has '## [" + sdk.version + "]' (optionally followed by '(YYYY-MM-DD)')");
  if (heading[1]) {
    const iso = heading[2] + "-" + heading[3] + "-" + heading[4];
    assert.equal(new Date(iso + "T00:00:00Z").toISOString().slice(0, 10), iso, "a real calendar date");
  } else {
    const start = changelog.indexOf(heading[0]);
    const next = changelog.indexOf("\n## ", start + 1);
    const section = changelog.slice(start, next === -1 ? undefined : next);
    assert.match(section, /date is added when/i, "an undated section carries the pending date note");
  }
});
