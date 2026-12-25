// @customdomain/node release wiring: the package is in release.yml with provenance and a dry run default, it is
// verified on the registry after a publish, it has a README of its own, and CHANGELOG.md and the root README
// say so. Reads files only; no network and nothing is published.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p) => readFileSync(join(root, p), "utf8");
const workflow = read(".github/workflows/release.yml");
const pkg = JSON.parse(read("packages/node/package.json"));
const DASH = new RegExp("[" + String.fromCharCode(0x2013, 0x2014) + "]");

// The text of one workflow step, from its "- name:" line to the next step.
const step = (name) => {
  const start = workflow.indexOf(`- name: ${name}`);
  assert.notEqual(start, -1, `release.yml has no step named "${name}"`);
  const next = workflow.indexOf("\n      - name:", start + 1);
  return workflow.slice(start, next === -1 ? undefined : next);
};

test("release.yml publishes @customdomain/node from packages/node after the build", () => {
  const s = step("Publish @customdomain/node");
  assert.match(s, /working-directory: packages\/node/);
  assert.ok(workflow.indexOf("pnpm -r build") < workflow.indexOf("Publish @customdomain/node"));
});

test("the node publish step has provenance and public access, and a dry run publishes nothing", () => {
  const s = step("Publish @customdomain/node");
  assert.match(s, /pnpm publish --no-git-checks --provenance --access public/);
  assert.match(s, /inputs\.dry_run/);
  assert.match(s, /pnpm publish --no-git-checks --dry-run/);
  // The only publish without --dry-run is the provenance one.
  const publishes = s.split("\n").filter((l) => /pnpm publish/.test(l));
  assert.equal(publishes.filter((l) => !/--dry-run/.test(l)).every((l) => /--provenance/.test(l)), true);
  assert.match(workflow, /dry_run:[\s\S]*?default: true/);
});

test("a version already on npm is skipped, so a tag for the browser SDK cannot fail on a node republish", () => {
  const s = step("Publish @customdomain/node");
  assert.match(s, /npm view "@customdomain\/node@\$\{?VERSION\}?" version/);
  assert.match(s, /GITHUB_OUTPUT/);
});

test("the live registry check covers @customdomain/node only when the workflow published it", () => {
  const v = step("VERIFY on the live registry (dist-tags + tarball diff + provenance)");
  assert.match(v, /VERIFY_NODE/);
  const sh = read("scripts/verify-release.sh");
  assert.match(sh, /@customdomain\/node/);
  assert.match(sh, /packages\/node\/src/);
  assert.match(sh, /VERIFY_NODE/);
});

test("package.json scripts point at files that exist", () => {
  for (const [name, cmd] of Object.entries(pkg.scripts)) {
    for (const m of cmd.matchAll(/(?:^|\s)node\s+((?:\.\.?\/)?[\w./-]+\.mjs)/g)) {
      assert.ok(existsSync(join(root, "packages/node", m[1])), `script "${name}" runs ${m[1]}, which does not exist`);
    }
  }
  assert.equal(pkg.publishConfig.provenance, true);
  assert.equal(pkg.publishConfig.access, "public");
});

test("packages/node/README.md documents install, the client, the server helpers and webhooks", () => {
  assert.ok(existsSync(join(root, "packages/node/README.md")), "packages/node/README.md is missing");
  const r = read("packages/node/README.md");
  for (const needle of [
    "# @customdomain/node",
    "npm install @customdomain/node",
    "CUSTOMDOMAIN_API_KEY",
    "mintToken",
    "listAllConnections",
    "paginate",
    "verifySignature",
    "parseWebhook",
    "Idempotency",
    "CustomDomain™",
    "CHANGELOG.md",
    pkg.version,
  ]) assert.ok(r.includes(needle), `README lacks ${needle}`);
  assert.doesNotMatch(r, DASH, "README uses a dash character");
  assert.doesNotMatch(r, /Custom Domain™|Customdomain™/);
});

test("the README does not promise that a retry never repeats a write", () => {
  const r = read("packages/node/README.md").replace(/\s+/g, " ");
  assert.doesNotMatch(r, /never repeats a write/i);
  assert.doesNotMatch(r, /a repeat from your side is safe/i);
  // It says when the key protects a retry, when it does not, and what to do for a write that must not repeat.
  assert.match(r, /switched on/i);
  assert.match(r, /ignores the header/i);
  assert.match(r, /maxRetries: 0/);
});

test("CHANGELOG.md and the root README name the package", () => {
  const c = read("CHANGELOG.md");
  const start = c.indexOf("## [0.7.0]");
  const end = c.indexOf("\n## [", start + 1);
  assert.ok(start >= 0 && end > start, "CHANGELOG.md has a [0.7.0] section");
  const section = c.slice(start, end);
  assert.match(section, /@customdomain\/node/);
  assert.match(section, /0\.1\.0/);
  assert.doesNotMatch(section, DASH);
  const r = read("README.md");
  assert.match(r, /packages\/node\//);
  assert.match(r, /packages\/node\/README\.md/);
});
