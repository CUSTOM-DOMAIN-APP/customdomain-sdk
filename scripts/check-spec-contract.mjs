#!/usr/bin/env node
// Contract check: every HTTP call the SDK makes must exist in the
// published OpenAPI spec (spec/openapi-v1.yaml, a pinned copy; see spec/README.md).
//
// It reads packages/sdk/src, lists each method and path
// the code calls, and fails when one is not an operation in the spec. No network
// and no dependencies: the spec is block-style YAML, so paths and methods are
// read by indentation.
//
// It also fails when the reader itself goes blind: a fetch call it cannot turn
// into a method and path, or an allowlist entry that is no longer needed.
//
// Run: node scripts/check-spec-contract.mjs
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// The widget's own calls are checked in the product repository, where its source lives.
const SOURCE_DIRS = ["packages/sdk/src"];
// The pinned copy by default; `--spec <file.json>` checks against another copy, such as the
// live https://api.customdomain.ai/v1/openapi.json saved to a file.
const specArg = process.argv.indexOf("--spec");
const SPEC = specArg > 0 && process.argv[specArg + 1] ? process.argv[specArg + 1] : "spec/openapi-v1.yaml";
const METHODS = ["get", "put", "post", "delete", "patch", "options", "head"];

// Calls the code makes that the public spec deliberately does not list. Each
// needs a reason. An entry the spec starts listing, or the code stops calling,
// fails the check so this list cannot rot.
const NOT_IN_PUBLIC_SPEC = {};

// ---- the spec: "METHOD /path" for every operation under `paths:` ----
function readSpec(file) {
  if (file.endsWith(".json")) {
    const doc = JSON.parse(readFileSync(file, "utf8"));
    return Object.entries(doc.paths || {}).flatMap(([path, item]) =>
      Object.keys(item)
        .filter((m) => METHODS.includes(m))
        .map((m) => ({ method: m.toUpperCase(), path: path.replace(/^\/v1(?=\/)/, "") }))
    );
  }
  const ops = [];
  let inPaths = false;
  let path = null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (/^paths:\s*$/.test(line)) {
      inPaths = true;
      continue;
    }
    if (!inPaths) continue;
    if (/^\S/.test(line) && !line.startsWith("#")) break; // next top-level key
    const p = line.match(/^  (\/\S*):\s*$/);
    if (p) {
      path = p[1];
      continue;
    }
    const m = line.match(/^    ([a-z]+):\s*$/);
    if (path && m && METHODS.includes(m[1])) ops.push({ method: m[1].toUpperCase(), path });
  }
  return ops;
}

// A spec path becomes a matcher: each {param} segment matches any one segment.
function matcher(specPath) {
  const re = specPath
    .split("/")
    .map((seg) => (/^\{[^}]+\}$/.test(seg) ? "[^/]+" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return new RegExp("^" + re + "$");
}

// ---- the code: every call site, as { method, path, where } ----
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return /\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts") ? [full] : [];
  });
}

// `${...}` in a template literal is a parameter, except a leading base-URL
// expression, which is dropped along with the /v1 prefix. A trailing `${st}`
// style query suffix is dropped with the query string.
function normalize(raw) {
  let p = raw.replace(/\?.*$/s, "");
  const i = p.indexOf("/v1/");
  if (i < 0) return null;
  p = p.slice(i + 3);
  return p.replace(/\$\{[^}]*\}/g, "{param}").replace(/\{param\}$/, (m, off) => (p[off - 1] === "/" ? m : ""));
}

function readCalls(file) {
  const src = readFileSync(file, "utf8");
  const where = (idx) => relative(root, file) + ":" + src.slice(0, idx).split("\n").length;
  const calls = [];

  // this.req<T>("POST", "/v1/x", ...) and this.reqEx(...)
  const reqRe = /\bthis\.req(?:Ex)?(?:<[^>]*>)?\(\s*"([A-Z]+)",\s*(["`])(\/v1[^"`]*)\2/g;
  for (const m of src.matchAll(reqRe)) calls.push({ method: m[1], path: normalize(m[3]), where: where(m.index) });
  // fetch(`${base}/v1/x`, { method: "POST", ... }); no method means GET
  const fetchRe = /^fetch\(\s*`([^`]*\/v1\/[^`]*)`\s*(?:,\s*\{([\s\S]*?)\}\s*\))?/;
  let fetchRead = 0;
  for (const m of src.matchAll(/\bfetch\(/g)) {
    const url = src.slice(m.index, m.index + 400).match(fetchRe);
    if (!url) continue;
    fetchRead++;
    const method = (url[2] && url[2].match(/method:\s*"([A-Z]+)"/)?.[1]) || "GET";
    calls.push({ method, path: normalize(url[1]), where: where(m.index) });
  }

  // sendJson({ url: `${base}/v1/x`, method: "POST", ... }) from the SDK transport; no method means GET
  const sendRe = /^sendJson\(\s*\{\s*url:\s*`([^`]*\/v1\/[^`]*)`\s*,([\s\S]*?)\}\s*\)/;
  let sendRead = 0;
  for (const m of src.matchAll(/\bsendJson\(/g)) {
    const call = src.slice(m.index, m.index + 600).match(sendRe);
    if (!call) continue;
    sendRead++;
    const method = call[2].match(/method:\s*"([A-Z]+)"/)?.[1] || "GET";
    calls.push({ method, path: normalize(call[1]), where: where(m.index) });
  }

  // this.connectionCall(cfg, "POST", `${connectionPath(id)}/nameservers:migrate`, body): the connection and
  // nameserver methods. connectionPath(id) is /v1/connections/{id}; no method means the call is not read.
  const connRe = /^this\.connectionCall\(\s*cfg,\s*"([A-Z]+)",\s*(?:`\$\{connectionPath\([^)]*\)\}([^`]*)`|connectionPath\([^)]*\))/;
  let connRead = 0;
  for (const m of src.matchAll(/\bthis\.connectionCall\(/g)) {
    const call = src.slice(m.index, m.index + 300).match(connRe);
    if (!call) continue;
    connRead++;
    calls.push({ method: call[1], path: normalize("/v1/connections/${id}" + (call[2] || "")), where: where(m.index) });
  }
  const connSites = (src.match(/\bthis\.connectionCall\(/g) || []).length;

  // Blind-spot guard: count every request site, then subtract the ones read
  // above and the widget's own request helper (it forwards a `path` variable;
  // its callers are the read sites). Anything left is a call this script cannot
  // see, which must fail rather than pass quietly.
  const reqSites = (src.match(/\bthis\.req(?:Ex)?(?:<[^>]*>)?\(/g) || []).length;
  const reqRead = (src.match(reqRe) || []).length;
  const reqForwarded = (src.match(/\bthis\.req(?:Ex)?(?:<[^>]*>)?\(method,/g) || []).length;
  const fetchSites = (src.match(/\bfetch\(/g) || []).length;
  // The SDK transport's one fetch sends whatever url sendJson was given; its callers are the read sites.
  const fetchHelper =
    (src.match(/\bfetch\(`\$\{this\.base\}\$\{path\}`/g) || []).length + (src.match(/\bfetch\(args\.url,/g) || []).length;
  // sendJson's own definition is not a call site.
  // connectionCall's own sendJson forwards a `path` variable; its callers are read above as connectionCall sites.
  const sendHelper = (src.match(/\bsendJson\(\{\s*url:\s*`\$\{cfg\.apiBase \|\| this\.apiBase\}\$\{path\}`/g) || []).length;
  const sendSites = (src.match(/\bsendJson\(/g) || []).length - (src.match(/\bfunction sendJson\(/g) || []).length - sendHelper;
  const unread = reqSites - reqRead - reqForwarded + (fetchSites - fetchRead - fetchHelper) + (sendSites - sendRead) + (connSites - connRead);
  return { calls, unread };
}

// ---- compare ----
const specOps = readSpec(SPEC.startsWith("/") ? SPEC : join(root, SPEC));
if (specOps.length < 100) {
  console.error(`FAIL: read only ${specOps.length} operations from ${SPEC}; the spec reader is broken or the file is truncated.`);
  process.exit(2);
}
const matchers = specOps.map((o) => ({ ...o, re: matcher(o.path) }));
const inSpec = (method, path) => matchers.some((o) => o.method === method && o.re.test(path));

const calls = [];
const problems = [];
for (const dir of SOURCE_DIRS) {
  for (const file of walk(join(root, dir))) {
    const r = readCalls(file);
    calls.push(...r.calls);
    if (r.unread !== 0) {
      problems.push(`${relative(root, file)}: ${r.unread} request call(s) the checker cannot read into a method and path; teach scripts/check-spec-contract.mjs about them`);
    }
  }
}
// The SDK makes two calls today (checkDomain and checkRecords); fewer means the reader went blind.
if (calls.length < 2) problems.push(`found only ${calls.length} SDK calls; the call reader is broken`);

const used = new Set();
for (const c of calls) {
  const key = `${c.method} ${c.path}`;
  used.add(key);
  const allowed = key in NOT_IN_PUBLIC_SPEC;
  const found = inSpec(c.method, c.path);
  if (!found && !allowed) problems.push(`${c.where}: ${key} is not an operation in ${SPEC}`);
  if (found && allowed) problems.push(`${c.where}: ${key} is in the spec now; remove it from NOT_IN_PUBLIC_SPEC`);
}
for (const key of Object.keys(NOT_IN_PUBLIC_SPEC)) {
  if (!used.has(key)) problems.push(`NOT_IN_PUBLIC_SPEC lists ${key} but no code calls it; remove the entry`);
}

const unique = [...used].sort();
console.log(`SDK calls (${unique.length} distinct, ${specOps.length} operations in the spec):`);
for (const key of unique) console.log("  " + (key in NOT_IN_PUBLIC_SPEC ? "allowed " : "ok      ") + key);
if (problems.length) {
  console.error("\nFAIL: the SDK calls something the published API spec does not describe:");
  for (const p of problems) console.error("  " + p);
  console.error("\nFix the call, or refresh the pinned spec (see spec/README.md) if the API gained the route.");
  process.exit(1);
}
console.log("\nOK: every SDK call matches the spec.");
