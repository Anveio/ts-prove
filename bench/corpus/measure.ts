import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, lstatSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { scanText, summary, sourceName, excluded } from "../../src/scan.ts";
import { dir, git, pins, root } from "./fetch.ts";
import { hash } from "../../src/parse.ts";

const revision = "f1221fdb68dda3018299894f08e22683895771e6";
const cache = resolve(root, "../analysis");
mkdirSync(cache, { recursive: true });
async function original() {
  const base = join(cache, "release");
  mkdirSync(base, { recursive: true });
  for (const [name, digest] of [
    ["ir", "ad5f9d26a5a25cb3f62841f0bd02e7b217ef97946ceb39078306f8e5781e1e81"],
    ["parse", "92863627be2c916768f334fa23c72d639ca6628e04575eab1fbc0812c507517b"],
  ]) {
    const path = "src/" + name + ".ts";
    const proc = spawnSync("git", ["show", revision + ":" + path], {
      encoding: "utf8",
      cwd: resolve(import.meta.dirname, "../.."),
    });
    const text =
      proc.status === 0
        ? proc.stdout
        : await (
            await fetch("https://raw.githubusercontent.com/Anveio/ts-prove/" + revision + "/" + path)
          ).text();
    assert.equal(hash(text), digest, "Unexpected baseline source");
    // Expose the same internal body translator. An inert predicate supplies the
    // required clause for this old API. No solver is invoked or proof counted.
    writeFileSync(join(base, name + ".ts"), text + (name === "parse" ? "\nexport {parseDefinition};\n" : ""));
  }
  const { parseDefinition } = await import(join(base, "parse.ts"));
  return (sf: any, n: any) =>
    parseDefinition(sf, n, [{ name: "ensures", text: "true", line: 1 }], "", new Map(), {}).body.sort;
}
const baseline = process.argv.includes("--baseline");
const assess = baseline ? await original() : undefined;
const tag = baseline ? "baseline" : "current";
const ids = process.argv.slice(2).filter((x) => !x.startsWith("-"));
const results = [],
  failures = [];
for (const p of pins) {
  if (ids.length && !ids.includes(p.id)) continue;
  assert.equal(git(p, ["rev-parse", "HEAD"]).trim(), p.ref);
  const entries = git(p, ["ls-tree", "-rz", p.ref, "--", ...p.roots])
    .split("\0")
    .filter(Boolean);
  const files = entries.flatMap((entry) => {
    const [meta, file] = entry.split("\t");
    const [mode, kind, oid] = meta.split(" ");
    if (!mode.startsWith("100") || kind !== "blob" || !sourceName(file) || excluded(file)) return [];
    return [{ file, oid }];
  });
  const totals = summary(),
    rows: string[] = [];
  const digest = createHash("sha256");
  for (const { file, oid } of files) {
    const path = join(dir(p), file);
    assert.ok(lstatSync(path).isFile());
    const bytes = readFileSync(path);
    const actual = createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex");
    assert.equal(actual, oid, p.id + "/" + file + " differs from pinned git blob");
    digest.update(file + "\0" + oid + "\n");
    const result = scanText(file, bytes.toString(), totals, {}, assess);
    if (result.error) failures.push({ id: p.id, file, error: result.error });
    rows.push(JSON.stringify({ file, oid, rows: result.rows }));
  }
  assert.ok(totals.files, p.id + " source root is empty");
  assert.equal(totals.bodies, totals.candidates + Object.values(totals.blockers).reduce((s, n) => s + n, 0));
  const inventory = rows.join("\n") + "\n";
  writeFileSync(join(cache, p.id + "-" + tag + ".jsonl"), inventory);
  results.push({
    id: p.id,
    ref: p.ref,
    sources: digest.digest("hex"),
    inventory: hash(inventory),
    ...totals,
  });
  console.log(p.id, totals.files, totals.parseFailures, totals.lines, totals.bodies, totals.candidates);
}
assert.equal(results.length, ids.length || pins.length);
const totals = { files: 0, parseFailures: 0, lines: 0, bodies: 0, candidates: 0 };
for (const item of results)
  for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += item[k];
console.log(tag, totals);
const saved = resolve(import.meta.dirname, tag + ".json");
const doc = JSON.stringify({ baseline: revision, totals, failures, results }, null, 2) + "\n";
writeFileSync(join(cache, tag + ".json"), doc);
if (!ids.length) {
  assert.equal(totals.parseFailures, 0, "Production syntax parse errors");
  if (process.argv.includes("--record")) writeFileSync(saved, doc);
  assert.ok(existsSync(saved), "Missing recorded inventory");
  assert.equal(
    hash(doc),
    hash(readFileSync(saved, "utf8")),
    "Inventory changed. Review .cache/analysis before recording.",
  );
}
