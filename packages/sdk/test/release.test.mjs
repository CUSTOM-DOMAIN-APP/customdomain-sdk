// Release readiness test: the two published packages and the SDK header agree on one version, and
// that version's CHANGELOG.md section has a release date, so the GitHub release notes
// (scripts/release-notes.sh) and the npm versions line up when the owner tags. Reads source files only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const sdk = JSON.parse(read("../package.json"));
const react = JSON.parse(read("../../react/package.json"));
const changelog = read("../../../CHANGELOG.md");

test("release readiness: sdk, react and SDK_VERSION all say the same version", () => {
  assert.equal(sdk.version, "0.7.0");
  assert.equal(react.version, sdk.version);
  const m = read("../src/transport.ts").match(/export const SDK_VERSION = "([^"]+)"/);
  assert.ok(m, "SDK_VERSION is exported from src/transport.ts");
  assert.equal(m[1], sdk.version);
});

test("release readiness: the CHANGELOG section for this version is dated and has no pending date note", () => {
  const re = new RegExp("^## \\[" + sdk.version.replace(/\./g, "\\.") + "\\] \\((\\d{4})-(\\d{2})-(\\d{2})\\)$", "m");
  const heading = changelog.match(re);
  assert.ok(heading, "CHANGELOG.md has '## [" + sdk.version + "] (YYYY-MM-DD)'");
  const date = new Date(heading[1] + "-" + heading[2] + "-" + heading[3] + "T00:00:00Z");
  assert.equal(date.toISOString().slice(0, 10), heading[0].slice(-11, -1), "a real calendar date");
  const start = changelog.indexOf(heading[0]);
  const next = changelog.indexOf("\n## ", start + 1);
  const section = changelog.slice(start, next === -1 ? undefined : next);
  assert.doesNotMatch(section, /date is added when/i);
});
