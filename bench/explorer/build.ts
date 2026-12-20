// Generate a portable report with no hosted assets or application code.
import assert from "node:assert/strict";
import { changes, target } from "../integration/changes.ts";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

const root = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
execFileSync(process.execPath, ["bench/corpus/report.ts", "--data"], { cwd: root, stdio: "inherit" });
const data = JSON.parse(read(".cache/analysis/report.json"));
const signatureRows = JSON.parse(read("bench/corpus/signatures.json")).issues;
const numericRows = JSON.parse(read("bench/corpus/finite.json")).records;
assert.equal(numericRows.length, data.numbers.length);
for (const [i, row] of numericRows.entries()) {
  const e = data.numbers[i];
  assert.ok(e.name === row.name && e.source === row.source && e.outcome === row.outcome);
  e.comment = row.comment;
}
for (const e of data.issues) {
  const row = signatureRows.find(
    (r: { source: string; name: string }) => r.source === e.source && r.name === e.name,
  );
  assert.ok(row && row.kind === e.kind);
  e.annotation = row.annotation;
  e.claim = row.claims?.[e.label];
}
const experiments = JSON.parse(read("bench/integration/edits.json")).records;
const apps = JSON.parse(read("bench/integration/apps.json"));
assert.equal(experiments.length, changes.length);
assert.equal(apps.length, changes.length);
data.edits = changes.map((change) => {
  const project = target(change).project;
  const r = experiments.find((r: { id: string }) => r.id === change.id);
  const app = apps.find((r: { id: string }) => r.id === project);
  assert.ok(r && app && app.experiment === change.id && app.before === app.after);
  assert.equal(app.baseline.failed, 0);
  assert.equal(app.failed.length === 0, app.after === app.edit);
  assert.equal(r.source, data.proofs.find((p: { id: string }) => p.id === change.id).source);
  return {
    ...change,
    project,
    failed: app.failed.length,
    baseline: app.baseline,
    source: r.source,
    claim: r.proof.failed,
    model: r.proof.model,
    extra: r.followup?.failed,
  };
});
const probes: { category: string; name: string; status: string }[] = [];
let category = "";
const matrix = read("docs/support.md");
for (const line of matrix.split("\n")) {
  if (line.startsWith("## ")) category = line.slice(3);
  const pair = /^\| (.*?) \| (.*?) \|$/.exec(line);
  if (!pair || pair[1] === "Probe" || pair[1] === "---") continue;
  probes.push({ category, name: pair[1], status: pair[2] });
}
assert.ok(probes.length > 0 && probes.length === Number(/these (\d+) probes/.exec(matrix)?.[1]));
const revision = existsSync(resolve(root, ".git"))
  ? execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim()
  : "main";
assert.match(revision, /^(main|[a-f0-9]{40})$/);
const template = read("bench/explorer/view.html");
const json = JSON.stringify({ ...data, probes, revision })
  .replaceAll("<", "\\u003c")
  .replaceAll("\u2028", "\\u2028")
  .replaceAll("\u2029", "\\u2029");
const placeholder = "/*EVIDENCE*/";
assert.equal(template.split(placeholder).length, 2);
const path = resolve(root, ".cache/analysis/explorer.html");
writeFileSync(
  path,
  template.replace(placeholder, () => json),
);
console.log(path);
