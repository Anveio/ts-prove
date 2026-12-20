import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import ts from "ts-parser";
import { hash, inspectBody, targetOf } from "../../src/parse.ts";
import { solveSamples, version } from "../../src/provers.ts";
import type { BodyRow } from "../../src/scan.ts";
import { dir, pins, root } from "./fetch.ts";
import { observe } from "./evaluator.ts";
import { ground, inputs } from "./vectors.ts";

const cache = resolve(root, "../analysis");
const record = process.argv.includes("--record");
const ids = process.argv.slice(2).filter((x) => !x.startsWith("-"));
const source = JSON.parse(readFileSync(join(cache, "current.json"), "utf8"));
const results = [];
const empty = () => ({
  bodies: 0,
  vectors: 0,
  noParameters: 0,
  constantBody: 0,
  directArgument: 0,
  aggregate: 0,
  computed: 0,
  value: 0,
  throw: 0,
  bound: 0,
});
const totals = empty();
const errors: string[] = [];
let batch: { location: string; smt: string }[] = [];
let bytes = 0;
function flush() {
  if (!batch.length) return;
  const answers = solveSamples(batch.map((b) => b.smt));
  for (const [i, answer] of answers.entries())
    if (answer !== "unsat") {
      const issue = batch[i];
      errors.push(issue.location + " differs from the ground SMT evaluation");
      if (errors.length < 10) writeFileSync(join(cache, "mismatch-" + errors.length + ".smt2"), issue.smt);
    }
  batch = [];
  bytes = 0;
}
for (const p of pins) {
  if (ids.length && !ids.includes(p.id)) continue;
  const project = source.results.find((r: { id: string }) => r.id === p.id);
  assert.equal(project.ref, p.ref);
  const list = readFileSync(join(cache, p.id + "-current.jsonl"), "utf8");
  assert.equal(hash(list), project.inventory);
  const count = empty();
  const digest = createHash("sha256");
  for (const line of list.trim().split("\n")) {
    const { file, rows, oid } = JSON.parse(line) as { file: string; rows: BodyRow[]; oid: string };
    const wanted = new Map(rows.filter((r) => !r.reason).map((r) => [r.line + ":" + r.column, r]));
    if (!wanted.size) continue;
    const raw = readFileSync(join(dir(p), file));
    assert.equal(
      createHash("sha1")
        .update("blob " + raw.length + "\0")
        .update(raw)
        .digest("hex"),
      oid,
    );
    const sf = ts.createSourceFile(file, raw.toString(), ts.ScriptTarget.Latest, true);
    function visit(n: ts.Node) {
      if (ts.isFunctionLike(n) && "body" in n && n.body) {
        const pos = sf.getLineAndCharacterOfPosition(n.getStart(sf));
        const key = pos.line + 1 + ":" + (pos.character + 1);
        const row = wanted.get(key);
        if (row) {
          wanted.delete(key);
          const where = p.id + "/" + file + ":" + key + " " + row.name;
          try {
            const target = targetOf(n);
            assert.ok(target);
            const { body, domains } = inspectBody(sf, target);
            assert.equal(row.sort, body.body.sort);
            const query = ground({ ...body, requires: [], ensures: [], sha256: hash(sf.text) });
            const vectors = inputs(domains);
            if (!domains.length) count.noParameters++;
            count.bodies++;
            if (body.body.op === "arg") count.directArgument++;
            else if (
              ["true", "false", "string", "literal", "bigint", "undefined", "null"].includes(body.body.op)
            )
              count.constantBody++;
            else if (["newRecord", "newArray"].includes(body.body.op)) count.aggregate++;
            else count.computed++;
            for (const [i, args] of vectors.entries()) {
              const value = observe(n, args);
              const smt = query(args, value);
              const location = where + " vector " + i;
              digest.update(location + "\n" + smt);
              batch.push({ location, smt });
              bytes += smt.length;
              count.vectors++;
              count[value.kind]++;
              if (batch.length >= 128 || bytes > 1_000_000) flush();
            }
          } catch (err) {
            if (batch.length >= 128 || bytes > 1_000_000) throw err;
            errors.push(where + " " + (err as Error).message.slice(0, 220));
          }
        }
      }
      ts.forEachChild(n, visit);
    }
    visit(sf);
    assert.equal(wanted.size, 0);
  }
  flush();
  console.log(p.id, count.bodies, count.vectors, "vectors", errors.length, "problems so far");
  results.push({ id: p.id, ...count, digest: digest.digest("hex") });
  for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += count[k];
}
if (errors.length) {
  writeFileSync(join(cache, "mismatches.json"), JSON.stringify(errors, null, 2) + "\n");
  console.error(errors.slice(0, 12));
  throw Error(errors.length + " differential check failures");
}
assert.ok(results.length && results.length === (ids.length || pins.length));
assert.equal(
  totals.bodies,
  source.results
    .filter((p: { id: string }) => !ids.length || ids.includes(p.id))
    .reduce((n: number, p: { candidates: number }) => n + p.candidates, 0),
);
assert.equal(totals.bodies, totals.constantBody + totals.directArgument + totals.aggregate + totals.computed);
assert.equal(totals.vectors, totals.value + totals.throw + totals.bound);
const solver = version();
console.log(solver);
const report = JSON.stringify({ solver, totals, results }, null, 2) + "\n";
writeFileSync(join(cache, "differential.json"), report);
if (!ids.length) {
  const file = join(import.meta.dirname, "differential.json");
  if (record) writeFileSync(file, report);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  const v = (s: string) => s.match(/\b\d+\.\d+\.\d+\b/)?.[0];
  assert.ok(v(solver) && v(saved.solver) === v(solver), "Unexpected Z3 release");
  assert.deepEqual(totals, saved.totals);
  assert.equal(results.length, saved.results.length);
  for (const [i, row] of results.entries())
    assert.deepEqual(row, saved.results[i], "The vector set or model changed for " + row.id);
}
console.log("Matched", totals);
