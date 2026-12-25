// Build step, run from a package folder after tsc: writes the CommonJS copy (.d.cts) of each declaration
// file in dist. A relative import in a .d.ts names the ES module file ("./transport.js"); in the copy it must
// name the CommonJS one ("./transport.cjs"), or TypeScript reads an ES module's types from a CommonJS file
// and reports an error. The *.assert files are checks of this repository, not types a user imports.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

for (const file of readdirSync("dist", { recursive: true }).map(String)) {
  if (!file.endsWith(".d.ts") || file.endsWith(".assert.d.ts")) continue;
  const types = readFileSync(join("dist", file), "utf8");
  const cts = types.replace(/((?:from|import\()\s*["']\.{1,2}\/[^"']+)\.js(["'])/g, "$1.cjs$2");
  writeFileSync(join("dist", file.replace(/\.d\.ts$/, ".d.cts")), cts);
}
