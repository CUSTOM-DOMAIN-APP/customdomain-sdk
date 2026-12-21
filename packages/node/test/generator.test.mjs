// @customdomain/node generator: the typed client in src/generated/ must be exactly what
// scripts/gen-node.mjs gives from spec/openapi-v1.json, and running the generator twice must change nothing.
// No network: the generator reads the pinned spec copy only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const gen = join(root, "scripts/gen-node.mjs");
const generated = ["schema.ts", "operations.ts"].map((n) => join(root, "packages/node/src/generated", n));
const read = () => generated.map((f) => readFileSync(f, "utf8"));

test("generator is repeatable: --check passes on the committed files", () => {
  const out = execFileSync("node", [gen, "--check"], { cwd: root, encoding: "utf8" });
  assert.match(out, /generated client is current/);
});

test("generator is repeatable: a second run writes the same bytes", () => {
  const before = read();
  execFileSync("node", [gen], { cwd: root, encoding: "utf8" });
  assert.deepEqual(read(), before);
  execFileSync("node", [gen], { cwd: root, encoding: "utf8" });
  assert.deepEqual(read(), before);
});
