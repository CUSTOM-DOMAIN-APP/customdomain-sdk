// README honesty test: the README inside each published tarball (customdomain-js and
// @customdomain/react) must not offer buying a domain without saying that buying is not available on
// the hosted CustomDomain™ service today. It packs each package with `npm pack` and reads the README
// out of the tarball, so it checks what npm users get, not the file in the working tree. It needs no
// install and no build. Remove it when buying goes live and the sentence is dropped from both READMEs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SENTENCE = /not available on the hosted service today/i;
const OFFERS_BUYING = /purchaseDomain|customdomain:purchase|buy-a-domain|Buy a domain/i;
const packages = { "customdomain-js": "..", "@customdomain/react": "../../react" };

function packedReadme(dir) {
  const out = mkdtempSync(join(tmpdir(), "cd-pack-"));
  try {
    execFileSync("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", out], {
      cwd: new URL(dir + "/", import.meta.url),
      stdio: ["ignore", "ignore", "inherit"],
    });
    const tarball = readdirSync(out).find((f) => f.endsWith(".tgz"));
    assert.ok(tarball, "npm pack wrote a tarball");
    return execFileSync("tar", ["-xzOf", join(out, tarball), "package/README.md"], { encoding: "utf8" });
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

for (const [name, dir] of Object.entries(packages)) {
  test(name + ": the packed README does not offer buying without saying it is not available today", () => {
    const readme = packedReadme(dir);
    assert.match(readme, OFFERS_BUYING, "the README documents buying (if it stops, delete this test)");
    assert.match(readme, SENTENCE, "the README says buying is not available on the hosted service today");

    // Every table row that offers buying carries the sentence itself.
    const rows = readme.split("\n").filter((l) => l.startsWith("|") && /purchaseDomain\(|customdomain:purchase/.test(l));
    for (const row of rows) assert.match(row, SENTENCE, "table row without the sentence: " + row.slice(0, 80));

    // Every section about selling or buying carries the sentence in its own body.
    const sections = readme.split(/^## /m).slice(1).filter((s) => /^(Selling|Buying|Purchas)/i.test(s));
    for (const s of sections) assert.match(s, SENTENCE, "section without the sentence: " + s.split("\n")[0]);
  });
}
