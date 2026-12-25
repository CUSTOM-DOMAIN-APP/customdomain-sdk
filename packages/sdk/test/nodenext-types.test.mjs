// Type test for ES module users: TypeScript with moduleResolution nodenext (or node16) resolves a relative
// import only when it names the file extension. An import without one in a shipped .d.ts loses its types
// without an error for a user with skipLibCheck on, so this compiles a small consumer against the built
// package and checks every shipped declaration file. Build first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");

for (const mode of ["nodenext", "node16"]) for (const kind of ["mts", "cts"]) test(`a ${mode} .${kind} file gets the package's types`, () => {
  const run = spawnSync(process.execPath, [tsc, "--noEmit", "--strict", "--types", "node", "--lib", "es2022,dom", "--target", "es2022", "--module", mode,
    "--moduleResolution", mode, join(pkg, "test/fixtures/nodenext/consumer." + kind)], { cwd: pkg, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

for (const name of ["sdk", "react", "node"]) {
  const dist = join(pkg, "..", name, "dist");
  test(`${name}: every relative import in a shipped declaration file names its extension`, { skip: !existsSync(dist) }, () => {
    const bad = [];
    for (const file of readdirSync(dist, { recursive: true }).map(String).filter((f) => /\.d\.c?ts$/.test(f))) {
      for (const m of readFileSync(join(dist, file), "utf8").matchAll(/(?:from|import\()\s*["'](\.{1,2}\/[^"']+)["']/g)) {
        if (!m[1].endsWith(file.endsWith(".d.cts") ? ".cjs" : ".js")) bad.push(`${file}: ${m[1]}`);
      }
    }
    assert.deepEqual(bad, []);
  });
}
