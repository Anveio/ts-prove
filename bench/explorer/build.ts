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
// These measured tables have only plain, unquoted columns. Reject schema or
// format changes, including newly quoted CSV fields, instead of guessing.
function table(path: string, header: string) {
  const [first, ...rows] = read("bench/tokens/" + path)
    .trimEnd()
    .split(/\r?\n/);
  assert.equal(first, header);
  return rows.map((line) => {
    assert.ok(!line.includes('"'));
    const parts = line.split(",");
    assert.equal(parts.length, header.split(",").length);
    return parts;
  });
}
function count(text: string) {
  assert.match(text, /^[1-9]\d*$/);
  assert.ok(Number.isSafeInteger(Number(text)));
  return Number(text);
}
const tokenCases = table(
  "comments.csv",
  "case,postconditions,added_comment_tokens,rattle_function,generated_rattle_tokens,source",
);
assert.equal(tokenCases.length, data.proofs.length);
const totalsByFile = new Map<string, { bodies: number; added: number }>();
for (const [i, row] of tokenCases.entries()) {
  const [id, claims, comment, name, generated, url] = row;
  const item = data.proofs[i];
  assert.equal(item.id, id);
  assert.equal(item.source, url);
  assert.equal(item.ensures.length, count(claims));
  assert.equal(item.translation ?? "", name);
  assert.equal(!!name, !!generated);
  item.commentTokens = count(comment);
  if (name) item.rattleTokens = count(generated);
  const file = url.split("#L")[0];
  const sum = totalsByFile.get(file) ?? { bodies: 0, added: 0 };
  totalsByFile.set(file, { bodies: sum.bodies + 1, added: sum.added + item.commentTokens });
}
const tokenFiles = table(
  "files.csv",
  "file,bodies,before_tokens,after_tokens,delta,separate_comments,source",
);
let before = 0,
  after = 0;
for (const [, bodies, oldSize, newSize, delta, added, url] of tokenFiles) {
  assert.deepEqual(totalsByFile.get(url), { bodies: count(bodies), added: count(added) });
  totalsByFile.delete(url);
  assert.equal(count(newSize) - count(oldSize), count(delta));
  before += count(oldSize);
  after += count(newSize);
}
assert.equal(totalsByFile.size, 0);
data.tokenFiles = { before, after, files: tokenFiles.length };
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
const history = JSON.parse(read("bench/historical/results.json"));
const { totals, rows, files } = history;
const versions: string[] = JSON.parse(read("bench/versions.json"));
assert.deepEqual(
  rows.map((row: { version: string }) => row.version),
  versions,
);
const names = files.map((file: { name: string }) => file.name).sort();
assert.equal(new Set(names).size, files.length);
const keys = new Set<string>();
for (const file of files) {
  const [project, ...path] = file.key.split("/");
  const app = apps.find((app: { id: string }) => app.id === project);
  const expected = app.files.find((f: { path: string }) => f.path === path.join("/"));
  assert.equal(file.before, expected.before);
  assert.equal(file.after, expected.after);
  assert.ok(file.before !== file.after && !keys.has(file.key));
  keys.add(file.key);
}
let identical = 0;
for (const row of rows) {
  assert.deepEqual([...Object.keys(row.checks), ...Object.keys(row.diagnostics)].sort(), names);
  for (const sha of Object.values(row.checks)) assert.match(String(sha), /^[a-f0-9]{64}$/);
  for (const codes of Object.values(row.diagnostics)) {
    assert.ok(Array.isArray(codes) && codes.length && codes.every((code) => /^(legacy|TS\d+)$/.test(code)));
  }
  identical += Object.keys(row.checks).length;
}
const pairs = rows.length * files.length;
assert.deepEqual(totals, {
  versions: rows.length,
  files: files.length,
  pairs,
  identical,
  diagnosticPairs: pairs - identical,
});
data.history = history;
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
