// A single, deliberately ambitious property for *all* no-assumption
// candidates with a static Number result. This is a stress test. Most
// upstream APIs do not promise closure over every finite Number.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash, inspectBody, parse } from "../../src/parse.ts";
import { solve, version, counterexample, strategy, loopWitness } from "../../src/provers.ts";
import { queries } from "../../src/smt.ts";
import { strongerProof } from "../../src/obligations.ts";
import { observe } from "./evaluator.ts";
import { encode } from "./vectors.ts";
import { edges } from "./edges.ts";
import { extract, describeValue, evaluate } from "./engine.ts";
import { transpile, compilers, close } from "./transpile.ts";
import { files, selectedPins, ids, mark, cache } from "./indexed.ts";
import { concrete } from "./replay.ts";

const totals = { bodies: 0, proved: 0, nonfinite: 0, throws: 0, bound: 0, empty: 0, unknown: 0, replayed: 0 };
const records = [];
const out = join(cache, "finite");
mkdirSync(out, { recursive: true });
const solver = version();
const resourceLimit = 1000000000;
const claim = "Number.isFinite(result)";
try {
  for (const p of selectedPins) {
    let total = 0;
    for (const { sf, file, oid, sites, text } of files(p))
      for (const site of sites) {
        if (site.row.sort !== "number") continue;
        const { target, node, row, where } = site;
        const { body: b, domains } = inspectBody(sf, target);
        const pres = b.params.flatMap((x) =>
          x.sort === "number"
            ? ["Number.isFinite(" + x.name + ")"]
            : x.sort === "unknown" && (!x.kinds || x.kinds.includes("number"))
              ? ["(typeof " + x.name + "!=='number'||Number.isFinite(" + x.name + "))"]
              : [],
        );
        const comment = pres.map((x) => "@requires " + x + " ").join("") + "@ensures " + claim;
        const marked = mark(text, [site], () => comment);
        const [d, ...more] = parse(file, marked);
        assert.equal(more.length, 0);
        assert.equal(d.body.sort, "number");
        assert.equal(d.ensures.length, 1);
        assert.equal(d.ensures[0].label, claim);
        let outcome: "proved" | "nonfinite" | "throws" | "bound" | "empty" | "unknown" = "proved";
        const attempted = [];
        let model: Record<string, string> | undefined;
        const start = performance.now();
        // First try concrete finite boundary witnesses. A specialized query
        // may only refute a property. All successful proofs use the full domain.
        const witnesses = new Map<string, unknown[]>();
        for (const args of edges(domains, d.body)) {
          if (args.some((x) => typeof x === "number" && !Number.isFinite(x))) continue;
          const v = observe(node, args);
          const key =
            v.kind === "bound"
              ? "bound"
              : v.kind === "throw"
                ? "returns"
                : v.kind === "value" && !Number.isFinite(v.value)
                  ? "ensures"
                  : undefined;
          if (key && !witnesses.has(key)) witnesses.set(key, args);
          if (witnesses.size && b.returns.op === "true" && b.bounded.op === "true") break;
        }
        for (const [index, general] of queries(d).entries()) {
          const fixed = witnesses.get(general.kind);
          const original = fixed
            ? {
                ...general,
                smt: general.smt.replace(
                  /^\(declare-const (x(\d+)) (\w+)\)$/gm,
                  (_, name, i, sort) =>
                    "(define-fun " +
                    name +
                    " () " +
                    sort +
                    " " +
                    encode(fixed[Number(i)], d.params[Number(i)].sort) +
                    ")",
                ),
              }
            : general;
          const sample = fixed ? undefined : loopWitness(general, d);
          const broad = fixed ? undefined : strongerProof(d, index, general);
          const q = sample ?? broad ?? { ...original, smt: strategy(original.smt) };
          // Deterministic resource cap for this batch only. No unknown or timeout
          // can be credited as proof. Keep the original solver inputs for inspection.
          const digest = hash(q.smt);
          const path = join(out, digest + ".smt2");
          if (!existsSync(path)) writeFileSync(path, q.smt);
          let verdict: string;
          try {
            verdict = solve("(set-option :rlimit " + resourceLimit + ")\n" + q.smt);
          } catch (e) {
            if (
              !/did not decide the obligation\.\s+unknown|out of memory|memory exceeded/i.test(
                (e as Error).message,
              )
            )
              throw new Error(where + " " + q.kind + " " + digest + " " + (e as Error).message);
            verdict = "unknown";
          }
          attempted.push({
            kind: q.kind,
            sha256: digest,
            verdict,
            ...(fixed || sample ? { concrete: true } : {}),
            ...(broad ? { arbitraryCodeUnits: true } : {}),
          });
          if (broad) assert.equal(verdict, "unsat", "A wider input domain may only prove the property");
          if (fixed || sample) assert.equal(verdict, "sat", "A fixed input may only demonstrate a violation");
          if (verdict === q.expect) continue;
          if (verdict === "unknown") {
            outcome = "unknown";
            break;
          }
          if (q.kind === "domain") {
            outcome = "empty";
            break;
          }
          assert.ok(q.kind === "returns" || q.kind === "bound" || q.kind === "ensures");
          outcome = q.kind === "returns" ? "throws" : q.kind === "bound" ? "bound" : "nonfinite";
          const maxString = Math.max(32, ...(fixed ?? []).map((v) => (typeof v === "string" ? v.length : 0)));
          model = counterexample(d, q, maxString);
          const refs = new Map<string, unknown>();
          const args = d.params.map((x) => concrete(model![x.name], refs));
          assert.ok(
            args.every((v) => typeof v !== "number" || Number.isFinite(v)),
            where + " invalid precondition",
          );
          const deps = new Map<string, string>();
          const value = observe(node, args, 8, deps);
          if (outcome === "bound") {
            assert.equal(value.kind, "bound");
            break;
          }
          if (outcome === "throws") {
            assert.equal(value.kind, "throw");
          } else {
            assert.ok(
              value.kind === "value" && typeof value.value === "number" && !Number.isFinite(value.value),
            );
            assert.ok(Object.is(concrete(model.result, refs), value.value));
          }
          const expected =
            value.kind === "value" ? describeValue(value.value, [...refs.values()]) : ["throw"];
          for (const v of compilers) {
            const compiled = await transpile(file.replace(/\.[cm]([jt]s)$/i, ".$1"), extract(node, deps), v);
            assert.equal(compiled.diagnostics.length, 0);
            assert.deepEqual(
              evaluate(compiled.code, [args], [...refs.values()]),
              [expected],
              where + " " + v + " runtime",
            );
          }
          totals.replayed++;
          break;
        }
        const ms = Math.round(performance.now() - start);
        const shape = d.body.op === "literal" ? "constant" : d.body.op === "arg" ? "argument" : "expression";
        const source = "https://github.com/" + p.repo + "/blob/" + p.ref + "/" + file + "#L" + row.line;
        records.push({
          project: p.id,
          file,
          oid,
          source,
          line: row.line,
          column: row.column,
          name: row.name,
          shape,
          comment,
          outcome,
          attempted,
          model,
        });
        totals.bodies++;
        totals[outcome]++;
        total++;
        if (ms > 500 || outcome !== "proved") console.log(where, outcome, ms, model?.result ?? "");
      }
    console.log(p.id, total, "numeric cases", totals.bodies, "so far");
  }
} finally {
  await close();
}
console.log(totals);
assert.equal(
  totals.bodies,
  totals.proved + totals.nonfinite + totals.throws + totals.bound + totals.empty + totals.unknown,
);
assert.equal(totals.replayed, totals.nonfinite + totals.throws);
const result = JSON.stringify({ solver, resourceLimit, claim, totals, records }, null, 2) + "\n";
writeFileSync(join(cache, ids.length ? "finite-subset.json" : "finite.json"), result);
if (!ids.length) {
  const path = join(import.meta.dirname, "finite.json");
  if (process.argv.includes("--record")) writeFileSync(path, result);
  const stable = (s: string) => JSON.parse(s, (k, v) => (k === "solver" || k === "model" ? undefined : v));
  assert.deepEqual(stable(result), stable(readFileSync(path, "utf8")));
}
