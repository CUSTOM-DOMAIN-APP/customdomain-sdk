// Build step: writes the CommonJS copy (.d.cts) of each shipped declaration file. A relative import in a
// .d.ts names the ES module file ("./transport.js"); in the copy it must name the CommonJS one
// ("./transport.cjs"), or TypeScript reads an ES module's types from a CommonJS file and reports an error.
import { readFileSync, writeFileSync } from "node:fs";

for (const name of ["index", "transport", "compat", "store", "svelte", "vue", "testing", "webhooks"]) {
  const types = readFileSync(`dist/${name}.d.ts`, "utf8");
  writeFileSync(`dist/${name}.d.cts`, types.replace(/((?:from|import\()\s*["']\.\/[^"']+)\.js(["'])/g, "$1.cjs$2"));
}
