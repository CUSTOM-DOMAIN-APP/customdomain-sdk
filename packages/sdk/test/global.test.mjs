// The SDK global is opt in. Run against the BUILT output, which is what npm ships.
// Importing the ES module or the CJS build must leave window untouched; installGlobal()
// and the script tag (IIFE) build are the ways to get the global.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const here = (p) => new URL(p, import.meta.url);
let win;
let readyEvents;

beforeEach(() => {
  win = new EventTarget();
  readyEvents = [];
  win.addEventListener("customdomain:ready", () => readyEvents.push("ready"));
  globalThis.window = win;
});

afterEach(() => {
  delete globalThis.window;
});

test("importing the ES module sets no global and fires no event", async () => {
  await import(here("../dist/index.js").href + "?no-global");
  assert.equal(win.customdomain, undefined);
  assert.equal(win.entri, undefined);
  assert.equal(readyEvents.length, 0);
});

test("requiring the CJS build sets no global and fires no event", () => {
  const cjs = require("../dist/index.cjs");
  assert.equal(typeof cjs.installGlobal, "function");
  assert.equal(win.customdomain, undefined);
  assert.equal(win.entri, undefined);
  assert.equal(readyEvents.length, 0);
});

test("installGlobal() sets window.customdomain and fires ready, without window.entri", async () => {
  const mod = await import(here("../dist/index.js").href + "?install");
  const returned = mod.installGlobal();
  assert.equal(win.customdomain, mod.customdomain);
  assert.equal(returned, mod.customdomain);
  assert.equal(readyEvents.length, 1);
  assert.equal(win.entri, undefined);
  mod.installGlobal();
  assert.equal(readyEvents.length, 1, "a second call does not fire ready again");
});

test("installGlobal({ entriCompat: true }) also installs window.entri", async () => {
  const mod = await import(here("../dist/index.js").href + "?install-entri");
  mod.installGlobal({ entriCompat: true });
  assert.equal(win.customdomain, mod.customdomain);
  assert.equal(typeof win.entri.showEntri, "function");
});

test("installGlobal() is a no-op without a window", async () => {
  delete globalThis.window;
  const mod = await import(here("../dist/index.js").href + "?no-window");
  assert.equal(mod.installGlobal(), undefined);
});

test("the customdomain-js/global entry installs both globals and shares the main entry's instance (ESM)", async () => {
  const globalMod = await import(here("../dist/global.js").href + "?global-entry");
  const main = await import(here("../dist/index.js").href);
  assert.equal(win.customdomain, main.customdomain, "window.customdomain is the exported singleton");
  assert.equal(globalMod.customdomain, main.customdomain);
  assert.equal(globalMod.CustomDomainError, main.CustomDomainError, "one error class");
  assert.equal(typeof win.entri.showEntri, "function");
  assert.equal(readyEvents.length, 1);
  main.installGlobal();
  main.installGlobal({ entriCompat: true });
  assert.equal(readyEvents.length, 1, "a later installGlobal() does not fire ready again");
  assert.equal(win.customdomain, main.customdomain);
});

test("the customdomain-js/global entry shares the main entry's instance (CJS)", () => {
  const globalCjs = require("../dist/global.cjs");
  const main = require("../dist/index.cjs");
  assert.equal(win.customdomain, main.customdomain, "window.customdomain is the exported singleton");
  assert.equal(globalCjs.customdomain, main.customdomain);
  assert.equal(globalCjs.CustomDomainError, main.CustomDomainError, "one error class");
  assert.equal(typeof win.entri.showEntri, "function");
  assert.equal(readyEvents.length, 1);
  main.installGlobal();
  assert.equal(readyEvents.length, 1, "a later installGlobal() does not fire ready again");
});

test("an existing window.entri is left alone by installGlobal({ entriCompat: true })", async () => {
  const mine = { showEntri() {} };
  win.entri = mine;
  const entriEvents = [];
  win.addEventListener("entri:ready", () => entriEvents.push("entri:ready"));
  win.addEventListener("onSuccess", () => entriEvents.push("onSuccess"));
  const mod = await import(here("../dist/index.js").href + "?existing-entri");
  mod.installGlobal({ entriCompat: true });
  assert.equal(win.entri, mine, "window.entri is not replaced");
  assert.equal(win.customdomain, mod.customdomain, "window.customdomain is still installed");
  win.dispatchEvent(new CustomEvent("customdomain:success", { detail: {} }));
  assert.deepEqual(entriEvents, [], "no entri:ready and no onSuccess alias");
});

test("the script tag bundle still sets window.customdomain and window.entri", () => {
  const sandboxWindow = new EventTarget();
  const ready = [];
  sandboxWindow.addEventListener("customdomain:ready", () => ready.push("ready"));
  const code = readFileSync(here("../dist/customdomain-sdk.js"), "utf8");
  vm.runInNewContext(code, { window: sandboxWindow, CustomEvent, console });
  assert.equal(typeof sandboxWindow.customdomain.open, "function");
  assert.equal(typeof sandboxWindow.entri.showEntri, "function");
  assert.equal(ready.length, 1);
});

test("the script tag bundle leaves an existing window.entri alone", () => {
  const sandboxWindow = new EventTarget();
  const mine = { showEntri() {} };
  sandboxWindow.entri = mine;
  const seen = [];
  sandboxWindow.addEventListener("entri:ready", () => seen.push("entri:ready"));
  sandboxWindow.addEventListener("onSuccess", () => seen.push("onSuccess"));
  const code = readFileSync(here("../dist/customdomain-sdk.js"), "utf8");
  vm.runInNewContext(code, { window: sandboxWindow, CustomEvent, console });
  assert.equal(sandboxWindow.entri, mine, "window.entri is not replaced");
  assert.equal(typeof sandboxWindow.customdomain.open, "function");
  sandboxWindow.dispatchEvent(new CustomEvent("customdomain:success", { detail: {} }));
  assert.deepEqual(seen, [], "no entri:ready and no onSuccess alias");
});

test("package.json names only the global entries in sideEffects", () => {
  const pkg = JSON.parse(readFileSync(here("../package.json"), "utf8"));
  assert.ok(Array.isArray(pkg.sideEffects));
  assert.ok(pkg.sideEffects.includes("./dist/global.js"));
  assert.ok(!pkg.sideEffects.some((f) => /dist\/index\./.test(f)));
  assert.ok(pkg.exports["./global"]);
});

test("global type declarations point at the main entry with a file extension", () => {
  // Without the extension, TypeScript on moduleResolution nodenext cannot resolve
  // dist/global.d.ts, so window.customdomain and the named exports lose their types.
  for (const ext of ["d.ts", "d.cts"]) {
    const dts = readFileSync(here(`../dist/global.${ext}`), "utf8");
    assert.match(dts, /from "\.\/index\.js"/);
    assert.doesNotMatch(dts, /from "\.\/index"/);
  }
});
