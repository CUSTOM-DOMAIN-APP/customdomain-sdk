// Builds the `customdomain-js/global` entry (ESM and CJS). These files do not carry a second
// copy of the SDK: they import the main build next to them (index.js or index.cjs), so
// `window.customdomain`, `customdomain` and `CustomDomainError` from the main entry are the
// same objects after `import "customdomain-js/global"`. The script tag build is bundled
// separately and stays self contained.
import { build } from "esbuild";

for (const [format, ext] of [["esm", "js"], ["cjs", "cjs"]]) {
  await build({
    entryPoints: ["src/global.ts"],
    bundle: true,
    format,
    platform: "browser",
    sourcemap: true,
    outfile: `dist/global.${ext}`,
    plugins: [
      {
        name: "share-main-build",
        setup(b) {
          b.onResolve({ filter: /^\.\/index\.js$/ }, () => ({ path: `./index.${ext}`, external: true }));
        },
      },
    ],
  });
}
