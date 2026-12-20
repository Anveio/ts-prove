// Classify all explicit implementation return annotations. A widened
// domain can establish a proof, but a witness might violate the real input
// contract. Never credit a missing annotation or an unsupported body.
import ts from "ts-parser";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { checkSignature, type SignatureReport } from "../../src/signatures.ts";
import { hash } from "../../src/parse.ts";
import type { Definition } from "../../src/ir.ts";
import { files, selectedPins, ids, cache } from "./indexed.ts";
import { concrete } from "./replay.ts";
import { observe } from "./evaluator.ts";
import { extract, evaluate, describeValue } from "./engine.ts";
import { compilers, transpile, close } from "./transpile.ts";
import { version } from "../../src/provers.ts";

const output = join(cache, "signatures");
mkdirSync(output, { recursive: true });
const empty = () => ({
  total: 0,
  blocked: 0,
  unsupported: 0,
  verified: 0,
  refuted: 0,
  empty: 0,
  inconclusive: 0,
  replayed: 0,
  abstract: 0,
});
const counts = () => ({ bodies: 0, noExplicit: 0, predicate: empty(), return: empty() });
const totals = counts(),
  results = [],
  issues = [],
  full = [];
const stable = (s: string) => JSON.parse(s, (k, v) => (k === "model" || k === "solver" ? undefined : v));
async function confirm(d: Definition, fn: ts.FunctionLikeDeclaration, r: SignatureReport) {
  const labels = [];
  for (const check of r.checks ?? [])
    if (check.model) {
      const model = check.model;
      const refs = new Map<string, unknown>();
      const args = d.params.map((p) => concrete(model[p.name], refs));
      const deps = new Map<string, string>();
      const observed = observe(fn, args, 8, deps);
      labels.push(check.label);
      if (check.kind === "bound") {
        assert.equal(observed.kind, "bound");
        continue;
      }
      if (check.kind === "returns") assert.equal(observed.kind, "throw");
      else {
        assert.ok(observed.kind === "value");
        if (!/^<(object|array) -\d+>$/.test(model.result))
          assert.ok(Object.is(observed.value, concrete(model.result, refs)));
      }
      const opaque = [...refs.values()];
      const expected = observed.kind === "value" ? describeValue(observed.value, opaque) : ["throw"];
      for (const v of compilers) {
        const out = await transpile(d.file.replace(/\.[cm]([jt]s)$/i, ".$1"), extract(fn, deps), v);
        assert.equal(out.diagnostics.length, 0);
        const actual = evaluate(out.code, [args], opaque);
        assert.deepEqual(actual, [expected]);
        if (check.kind === "ensures") {
          // Also evaluate the failed predicate on the same inputs and
          // runtime result, using the original parameter names/defaults.
          const params = fn.parameters.map((p) => p.getText()).join(",");
          const predicate =
            "const probe=(function(){" +
            extract(fn, deps) +
            "\nreturn function(" +
            params +
            "){const result=probe(...arguments);return (" +
            r.claims![check.label] +
            ");};})();";
          const js = await transpile(d.file.replace(/\.[cm]([jt]s)$/i, ".$1"), predicate, v);
          assert.equal(js.diagnostics.length, 0);
          assert.deepEqual(evaluate(js.code, [args], opaque), [["boolean", false]]);
        }
      }
    }
  assert.ok(labels.length);
  return labels;
}
try {
  for (const p of selectedPins) {
    const count = counts();
    const digest = createHash("sha256");
    for (const { file, sf, sites } of files(p, true)) {
      function visit(n: ts.Node) {
        if (ts.isFunctionLike(n) && "body" in n && n.body) {
          count.bodies++;
          if (!n.type) count.noExplicit++;
          else {
            const row = ts.isTypePredicateNode(n.type) ? count.predicate : count.return;
            row.total++;
            row.blocked++;
          }
        }
        ts.forEachChild(n, visit);
      }
      visit(sf);
      for (const site of sites) {
        const fn = site.node;
        if (!fn.type) continue;
        const defs: Definition[] = [];
        const r = checkSignature(sf, fn, {}, (q, d) => {
          defs.push(d);
          const path = join(output, hash(q.smt) + ".smt2");
          if (!existsSync(path)) writeFileSync(path, q.smt);
        });
        const row = count[r.kind];
        row.blocked--;
        row[r.status]++;
        const source = "https://github.com/" + p.repo + "/blob/" + p.ref + "/" + file + "#L" + r.line;
        const record = { project: p.id, source, ...r };
        digest.update(JSON.stringify(stable(JSON.stringify(record))) + "\n");
        full.push(record);
        if (r.status === "inconclusive" || r.status === "empty") {
          console.error(site.where, r.status, r.reason);
          issues.push(record);
        }
        if (r.status === "refuted") {
          try {
            const enormous = r.checks?.some((q) =>
              Object.values(q.model ?? {}).some((v) => {
                const m = v.match(/^<utf16 \d+ x (\d+)>$/);
                return m && Number(m[1]) > 131072;
              }),
            );
            if (enormous) {
              row.abstract++;
              issues.push({ ...record, abstract: true });
              continue;
            }
            const labels = await confirm(defs[0], fn, r);
            if (!labels.includes("bound")) row.replayed++;
            issues.push(record);
          } catch (e) {
            console.error(
              site.where,
              r.annotation,
              r.checks?.filter((q) => q.model).map((q) => q.model),
            );
            throw e;
          }
        }
      }
    }
    for (const k of ["predicate", "return"] as const) {
      const row = count[k];
      assert.equal(
        row.total,
        row.blocked + row.unsupported + row.verified + row.refuted + row.inconclusive + row.empty,
      );
      assert.ok(row.blocked >= 0);
      for (const field of Object.keys(row) as (keyof typeof row)[]) totals[k][field] += row[field];
    }
    totals.bodies += count.bodies;
    totals.noExplicit += count.noExplicit;
    assert.equal(count.bodies, count.predicate.total + count.return.total + count.noExplicit);
    console.log(
      p.id,
      count.predicate.verified,
      count.predicate.refuted,
      "predicates",
      count.return.verified,
      count.return.refuted,
      "returns",
    );
    results.push({ id: p.id, ...count, digest: digest.digest("hex") });
  }
} finally {
  await close();
}
console.log(totals);
if (!ids.length) {
  const inventory = JSON.parse(readFileSync(join(cache, "current.json"), "utf8"));
  assert.equal(totals.bodies, inventory.totals.bodies);
  const summary = JSON.stringify({ solver: version(), totals, results, issues }, null, 2) + "\n";
  const path = join(import.meta.dirname, "signatures.json");
  writeFileSync(join(cache, "signatures-all.json"), JSON.stringify(full, null, 2) + "\n");
  writeFileSync(join(cache, "signatures.json"), summary);
  if (process.argv.includes("--record")) writeFileSync(path, summary);
  assert.deepEqual(stable(summary), stable(readFileSync(path, "utf8")));
}
