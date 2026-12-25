// Type test: compiles a small ES module and a small CommonJS consumer against the built package with
// TypeScript's moduleResolution nodenext, the way a Node user's project does. Build first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");

for (const mode of ["nodenext", "node16"]) for (const kind of ["mts", "cts"]) test(`a ${mode} .${kind} file gets the package's types`, () => {
  const run = spawnSync(process.execPath, [tsc, "--noEmit", "--strict", "--types", "node", "--lib", "es2022,dom", "--target", "es2022",
    "--module", mode, "--moduleResolution", mode, join(pkg, "test/fixtures/nodenext/consumer." + kind)], { cwd: pkg, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
