#!/usr/bin/env node
// Spec coverage of @customdomain/node: every public operationId has a method.
//
// The published spec (spec/openapi-v1.json, a pinned copy of https://api.customdomain.ai/v1/openapi.json)
// is the public contract: the API leaves its internal routes out of it. This check reads it and the
// generated client (packages/node/src/generated/operations.ts) and fails when
//   - an operation has no table row or no method, or the row's method or path differs from the spec,
//   - the client has a method the spec no longer lists,
//   - the client was generated from another copy of the spec (sha256 in the generated header).
// It needs no install and no network, so it runs in the spec-contract job of .github/workflows/ci.yml and as part of `pnpm check:spec`.
//
//   node .ci/spec-coverage.mjs                  check against the pinned copy
//   node .ci/spec-coverage.mjs --live           also compare the pinned copy with the live spec (network)
//   node .ci/spec-coverage.mjs --spec file.json check against another copy
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const specArg = argv.indexOf("--spec");
const SPEC = specArg >= 0 && argv[specArg + 1] ? argv[specArg + 1] : join(root, "spec/openapi-v1.json");
const GENERATED = join(root, "packages/node/src/generated/operations.ts");
const METHODS = ["get", "put", "post", "delete", "patch", "head", "options"];

const operationsOf = (doc) => {
  const out = new Map();
  for (const [path, item] of Object.entries(doc.paths || {})) {
    for (const m of METHODS) if (item[m]) out.set(item[m].operationId, { method: m.toUpperCase(), path });
  }
  return out;
};

const raw = readFileSync(SPEC, "utf8");
const spec = operationsOf(JSON.parse(raw));
const gen = readFileSync(GENERATED, "utf8");

const rows = new Map();
for (const m of gen.matchAll(/^  (\w+): \{ method: "(\w+)", path: "([^"]+)"/gm)) rows.set(m[1], { method: m[2], path: m[3] });
const methods = new Set([...gen.matchAll(/^  (\w+)\(params: OperationParams<"(\w+)">/gm)].filter((m) => m[1] === m[2]).map((m) => m[1]));

const problems = [];
let covered = 0;
for (const [id, op] of spec) {
  const row = rows.get(id);
  if (!row) problems.push(`no table row for ${id} (${op.method} ${op.path})`);
  else if (row.method !== op.method || row.path !== op.path) problems.push(`${id}: client sends ${row.method} ${row.path}, spec says ${op.method} ${op.path}`);
  if (!methods.has(id)) problems.push(`no method for ${id} (${op.method} ${op.path})`);
  if (row && methods.has(id) && row.method === op.method && row.path === op.path) covered++;
}
for (const id of rows.keys()) if (!spec.has(id)) problems.push(`the client has ${id}, which the spec no longer lists`);

const sha = createHash("sha256").update(raw).digest("hex");
const genSha = (gen.match(/sha256 ([0-9a-f]{64})/) || [])[1];
if (specArg < 0 && genSha !== sha) problems.push(`operations.ts was generated from spec sha256 ${genSha}, the pinned copy is ${sha}: run node scripts/gen-node.mjs`);

if (argv.includes("--live")) {
  try {
    const live = operationsOf(await (await fetch("https://api.customdomain.ai/v1/openapi.json")).json());
    const added = [...live.keys()].filter((id) => !spec.has(id));
    const removed = [...spec.keys()].filter((id) => !live.has(id));
    if (added.length || removed.length) {
      console.log(`live spec drift: ${added.length} new (${added.join(", ") || "none"}), ${removed.length} gone (${removed.join(", ") || "none"}). Refresh with node scripts/gen-node.mjs --refresh.`);
    } else console.log("live spec: same operations as the pinned copy");
  } catch (e) {
    console.log(`live spec: could not compare (${e.message})`);
  }
}

const pct = spec.size ? ((covered / spec.size) * 100).toFixed(1) : "0.0";
console.log(`spec coverage: ${covered} of ${spec.size} public operations have a typed method (${pct}%)`);
if (problems.length) {
  for (const p of problems) console.error("  " + p);
  console.error(`spec coverage FAILED: ${problems.length} problem(s)`);
  process.exit(1);
}
