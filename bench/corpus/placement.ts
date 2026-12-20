// A parser-only marker probes attachment. No solver runs and no marker
// is credited as a checked property. Do not introduce line breaks (ASI).
import ts from "ts-parser";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { hash, inspectBody, targetOf, parse } from "../../src/parse.ts";
import type { Definition } from "../../src/ir.ts";
import type { BodyRow } from "../../src/scan.ts";
import { pins, dir, root } from "./fetch.ts";

const cache = resolve(root, "../analysis");
const source = JSON.parse(readFileSync(join(cache, "current.json"), "utf8"));
const results = [],
  errors: string[] = [];
const ids = process.argv.slice(2).filter((x) => !x.startsWith("-"));
type RecordBody = Pick<Definition, "params" | "body" | "returns" | "bounded" | "constants" | "assumptions">;
function fingerprint(d: RecordBody) {
  const seen = new Map<object, number>();
  return hash(
    JSON.stringify([d.params, d.body, d.returns, d.bounded, d.constants, d.assumptions], (_, v) => {
      if (v && typeof v === "object") {
        if (seen.has(v)) return { ref: seen.get(v) };
        seen.set(v, seen.size);
      }
      if (typeof v === "number" && (!Number.isFinite(v) || Object.is(v, -0)))
        return { special: Object.is(v, -0) ? "-0" : String(v) };
      return v;
    }),
  );
}
const totals = { files: 0, markers: 0, clashes: 0 };
for (const p of pins) {
  if (ids.length && !ids.includes(p.id)) continue;
  const project = source.results.find((r: { id: string }) => r.id === p.id);
  const list = readFileSync(join(cache, p.id + "-current.jsonl"), "utf8");
  assert.equal(hash(list), project.inventory);
  const counters = { files: 0, markers: 0, clashes: 0 };
  for (const line of list.trim().split("\n")) {
    const { file, oid, rows } = JSON.parse(line) as { file: string; oid: string; rows: BodyRow[] };
    const wanted = new Set(rows.filter((r) => !r.reason).map((r) => r.line + ":" + r.column));
    if (!wanted.size) continue;
    const raw = readFileSync(join(dir(p), file));
    assert.equal(
      createHash("sha1")
        .update("blob " + raw.length + "\0")
        .update(raw)
        .digest("hex"),
      oid,
    );
    const text = raw.toString();
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const insertions: { index: number; at: number; id: string; fingerprint: string }[] = [];
    function visit(n: ts.Node) {
      if (ts.isFunctionLike(n) && "body" in n && n.body) {
        const c = sf.getLineAndCharacterOfPosition(n.getStart(sf));
        const id = c.line + 1 + ":" + (c.character + 1);
        if (wanted.delete(id)) {
          const target = targetOf(n);
          assert.ok(target);
          const doc = (target as ts.Node & { jsDoc?: ts.JSDoc[] }).jsDoc?.[0];
          const at = doc?.getStart(sf) ?? target.getStart(sf);
          insertions.push({
            index: insertions.length,
            at,
            id,
            fingerprint: fingerprint(inspectBody(sf, target).body),
          });
        }
      }
      ts.forEachChild(n, visit);
    }
    visit(sf);
    assert.equal(wanted.size, 0);
    counters.files++;
    const label = (n: number) => n + "===" + n;
    function test(edits: typeof insertions) {
      try {
        let patched = text;
        for (const { index, at } of edits.slice().sort((a, b) => b.at - a.at)) {
          patched = patched.slice(0, at) + "/** @ensures " + label(index) + " */ " + patched.slice(at);
        }
        const definitions = parse(file, patched);
        assert.equal(definitions.length, edits.length);
        for (const edit of edits) {
          const d = definitions.find(
            (x) => x.ensures.length === 1 && x.ensures[0].label === label(edit.index),
          );
          assert.ok(d, "Marker attached to the wrong declaration");
          assert.equal(fingerprint(d), edit.fingerprint, "Translation changed after annotation");
        }
        counters.markers += edits.length;
      } catch (e) {
        if (edits.length > 1) {
          counters.clashes++;
          errors.push(p.id + "/" + file + " combined annotations " + (e as Error).message.slice(0, 150));
          const split = edits.length >> 1;
          test(edits.slice(0, split));
          test(edits.slice(split));
          return;
        }
        errors.push(p.id + "/" + file + ":" + edits[0].id + " " + (e as Error).message.slice(0, 160));
      }
    }
    test(insertions);
  }
  results.push({ id: p.id, ...counters });
  for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += counters[k];
  console.log(p.id, counters.markers, "markers", errors.length, "problems so far");
}
if (errors.length) {
  writeFileSync(join(cache, "attachment-errors.json"), JSON.stringify(errors, null, 2) + "\n");
  console.error(errors.slice(0, 12));
  throw Error(errors.length + " placement errors");
}
assert.ok(results.length && results.length === (ids.length || pins.length));
if (!ids.length) {
  assert.equal(totals.markers, source.totals.candidates);
  const report = JSON.stringify({ totals, results }, null, 2) + "\n";
  const file = join(import.meta.dirname, "placement.json");
  if (process.argv.includes("--record")) writeFileSync(file, report);
  assert.ok(readFileSync(file, "utf8") === report, "Placement counts changed");
}
console.log(totals);
