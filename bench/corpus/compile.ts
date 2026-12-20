// Compare whole files before and after simultaneously placing every marker.
// Diagnostics in the input are tracked separately from clean output pairs.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { files, selectedPins, expected, ids, mark, snapshot } from "./indexed.ts";
import { transpile, compilers, close } from "./transpile.ts";
const empty = () => ({ files: 0, markers: 0, cleanPairs: 0, diagnosticPairs: 0, changes: 0 });
const totals = empty(),
  results = [];
const exceptions: { file: string; version: string; diagnostics: number[]; changed: boolean }[] = [];
try {
  for (const p of selectedPins) {
    const count = empty();
    const digest = createHash("sha256");
    for (const { file, text, sites } of files(p)) {
      const patched = mark(text, sites, (_, i) => "@ensures " + i + "===" + i);
      count.files++;
      count.markers += sites.length;
      for (const version of compilers) {
        const a = await transpile(file, text, version);
        const b = await transpile(file, patched, version);
        const changed = a.code !== b.code || JSON.stringify(a.diagnostics) !== JSON.stringify(b.diagnostics);
        digest.update(file + "\0" + version + "\0" + JSON.stringify(a.diagnostics) + "\0" + a.code + "\0");
        if (changed || a.diagnostics.length) {
          exceptions.push({ file: p.id + "/" + file, version, diagnostics: a.diagnostics, changed });
        }
        if (changed) count.changes++;
        else if (a.diagnostics.length) count.diagnosticPairs++;
        else count.cleanPairs++;
      }
    }
    console.log(
      p.id,
      count.files,
      "files",
      count.changes,
      "changes",
      count.diagnosticPairs,
      "existing diagnostics",
    );
    results.push({ id: p.id, ...count, digest: digest.digest("hex") });
    for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += count[k];
  }
} finally {
  await close();
}
if (!ids.length) assert.equal(totals.markers, expected.candidates);
assert.equal(totals.files * 2, totals.changes + totals.cleanPairs + totals.diagnosticPairs);
console.log(totals);
snapshot("compile.json", { compilers, totals, results, exceptions });
assert.equal(totals.changes, 0, "Paired emission changed");
