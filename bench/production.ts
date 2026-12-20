import { checkEdit } from "./check-edit.ts";
import { replay } from "./replay.ts";
import { writeFileSync } from "node:fs";
import { arch, platform } from "node:os";
import { parse, hash } from "../src/parse.ts";
import { check, Refuted } from "../src/check.ts";
import { version } from "../src/provers.ts";
import {
  fixtures,
  prepare,
  oldMath,
  clamp,
  nonnegative,
  hours,
  three,
  vscode,
  type Fixture,
} from "./fixtures.ts";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";

process.chdir(resolve(import.meta.dirname, ".."));
const record = process.argv.includes("--record");
const runs = record ? 5 : 1;
const rows = [];
const edits = [];
const median = (values: number[]) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
for (const f of fixtures) {
  const p = await prepare(f);
  const edit = checkEdit(p.file, p.original, p.text);
  const measurements = [];
  for (let i = 0; i < runs; ++i) {
    const start = performance.now();
    const definitions = parse(p.file, p.text, p.includes);
    const results = definitions.map((d, i) => check(d, i, { requireRattle: f.native }));
    assert.equal(results.length, f.patches.length);
    assert.equal(
      results.every((r) => Boolean(r.anttDeclarations) === f.native),
      true,
    );
    const elapsed = Math.round(performance.now() - start);
    measurements.push({ elapsed, results });
  }
  const { results } = measurements[0];
  const times = measurements.map((m) => m.elapsed);
  const row = {
    id: f.id,
    url: "https://github.com/" + f.source.repo + "/blob/" + f.source.sha + "/" + f.source.path,
    sha256: f.source.hash,
    annotatedSha256: hash(p.text),
    names: results.map((r) => r.name),
    codeEdits: 0,
    edit,
    addedBytes: Buffer.byteLength(p.comments.join("")),
    postconditions: results.reduce((s, r) => s + r.claims, 0),
    satDomains: results.length,
    nativePaths: results.reduce((s, r) => s + (r.native?.paths ?? 0), 0),
    checkers: f.native ? ["Z3", "AnTT"] : ["Z3"],
    ms: times,
    medianMs: median(times),
  };
  console.log(
    "PASS",
    results.length + "/" + edit.callableBodies + " bodies",
    row.id,
    row.names.join(", "),
    row.postconditions,
    "claims",
    row.checkers.join(" + "),
    row.medianMs,
    "ms",
  );
  rows.push(row);
  edits.push({ id: f.id, comments: p.comments });
}
const unique = new Map(rows.map((r) => [r.sha256, r]));
const verifiedBodies = [...unique.values()].reduce((s, r) => s + r.names.length, 0);
const totalBodies = [...unique.values()].reduce((s, r) => s + r.edit.callableBodies, 0);
assert.equal(verifiedBodies, 6);
assert.equal(totalBodies, 44);
console.log(
  "Distinct functions with checked postconditions",
  verifiedBodies + "/" + totalBodies,
  "in five selected files",
);
function variant(f: Fixture, clauses: string[]): Fixture {
  return { ...f, native: false, patches: [{ ...f.patches[0], clauses }] };
}
const reverse = [
  "@requires value === 0 && min === 2 && max === 1",
  "@ensures min <= result && result <= max",
];
const negatives: [string, Fixture, Record<string, string>][] = [
  ["reversed-vscode", variant(clamp(vscode, false), reverse), { min: "2", max: "1", result: "1" }],
  ["reversed-three", variant(clamp(three, false), reverse), { min: "2", max: "1", result: "2" }],
  [
    "ky-finiteness",
    variant(nonnegative, ["@ensures !result || Number.isFinite(value)"]),
    { value: "Infinity", result: "true" },
  ],
  [
    "typescript-negative-zero",
    variant(oldMath, [
      "@requires Object.is(a, -0) && Object.is(b, 0)",
      "@ensures Object.is(result, Math.max(a, b))",
    ]),
    { a: "-0", b: "0", result: "-0" },
  ],
  [
    "date-fns-next-hour",
    variant(hours, ["@requires hours === 71582789", "@ensures result <= 4294967295"]),
    { hours: "71582789", result: "4294967340" },
  ],
];
const refutations = [];
for (const [test, f, expected] of negatives) {
  const p = await prepare(f);
  const [d] = parse(p.file, p.text, p.includes);
  try {
    check(d);
    assert.fail("Expected a counterexample for " + test);
  } catch (e) {
    if (!(e instanceof Refuted) || !e.model) throw e;
    for (const [key, value] of Object.entries(expected)) assert.equal(e.model[key], value);
    const replayed = await replay(f.source, e.model);
    console.log("REFUTED + REPLAYED", test, JSON.stringify(e.model));
    refutations.push({ test, clauses: f.patches[0].clauses, model: e.model, replayed });
  }
}
if (record) {
  writeFileSync(
    "bench/results.json",
    JSON.stringify(
      {
        runs,
        platform: platform(),
        arch: arch(),
        bun: Bun.version,
        z3: version(),
        verifiedBodies,
        totalBodies,
        rows,
        refutations,
      },
      null,
      2,
    ) + "\n",
  );
  writeFileSync("bench/comments.json", JSON.stringify(edits, null, 2) + "\n");
}
