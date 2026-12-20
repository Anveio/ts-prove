import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { inspectBody } from "../../src/parse.ts";
import { observe } from "./evaluator.ts";
import { inputs, tokens } from "./vectors.ts";
import { extract, describeValue, evaluate } from "./engine.ts";
import { transpile, compilers, close } from "./transpile.ts";
import { files, selectedPins, expected, ids, snapshot, cache } from "./indexed.ts";

const empty = () => ({
  bodies: 0,
  executedBodies: 0,
  vectors: 0,
  value: 0,
  throw: 0,
  boundSkipped: 0,
  distinctEmits: 0,
  evaluations: 0,
});
const totals = empty(),
  results = [];
const problems: string[] = [];
try {
  for (const p of selectedPins) {
    const count = empty(),
      digest = createHash("sha256");
    for (const { sf, file, sites } of files(p))
      for (const { node, target, where } of sites) {
        try {
          const { domains } = inspectBody(sf, target);
          const deps = new Map<string, string>();
          const rows: unknown[][] = [],
            wanted: unknown[] = [];
          for (const args of inputs(domains)) {
            const value = observe(node, args, 8, deps);
            count.vectors++;
            if (value.kind === "bound") {
              count.boundSkipped++;
              continue;
            }
            count[value.kind]++;
            rows.push(args);
            wanted.push(value.kind === "value" ? describeValue(value.value, tokens) : ["throw"]);
          }
          count.bodies++;
          const text = extract(node, deps);
          const programs = new Set<string>();
          for (const v of compilers) {
            // The isolated wrapper is a script. Keep JS/TS and JSX grammar
            // but remove extension-only module directives (.mjs adds export {}).
            const out = await transpile(file.replace(/\.[cm]([jt]s)$/i, ".$1"), text, v);
            assert.deepEqual(out.diagnostics, [], v + " isolated emit " + out.diagnostics.join(","));
            programs.add(out.code);
            digest.update(where + "\0" + v + "\0" + out.code + "\n");
          }
          if (!rows.length) continue;
          count.executedBodies++;
          count.distinctEmits += programs.size;
          for (const code of programs) {
            const actual = evaluate(code, rows);
            count.evaluations += rows.length;
            for (const [i, v] of actual.entries())
              if (JSON.stringify(v) !== JSON.stringify(wanted[i])) {
                throw Error(
                  "Vector " +
                    i +
                    " JS " +
                    JSON.stringify(v).slice(0, 120) +
                    " oracle " +
                    JSON.stringify(wanted[i]).slice(0, 120),
                );
              }
            digest.update(JSON.stringify(actual) + "\n");
          }
        } catch (e) {
          const message = where + " " + (e as Error).message.slice(0, 300);
          if (problems.length < 12) console.error(message);
          problems.push(message);
          if (problems.length >= 100) throw Error("Stopping after 100 errors");
        }
      }
    console.log(p.id, count.bodies, count.vectors, "vectors", problems.length, "issues");
    for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += count[k];
    results.push({ id: p.id, ...count, digest: digest.digest("hex") });
  }
} finally {
  await close();
  if (problems.length)
    writeFileSync(join(cache, "runtime-failures.json"), JSON.stringify(problems, null, 2) + "\n");
}
assert.equal(problems.length, 0, "Engine replay failed");
assert.equal(totals.vectors, totals.value + totals.throw + totals.boundSkipped);
if (!ids.length) assert.equal(totals.bodies, expected.candidates);
console.log(totals);
snapshot("runtime.json", {
  quickjs: "@jitl/quickjs-wasmfile-release-sync@0.32.0",
  compilers,
  totals,
  results,
});
