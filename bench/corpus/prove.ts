import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { check, natives, Refuted, writeBundle, type Result } from "../../src/check.ts";
import { header, program } from "../../src/natural.ts";
import { checkAnTT, version } from "../../src/provers.ts";
import { hash } from "../../src/parse.ts";
import { cases } from "./cases.ts";
import { definition, describe, metadata, original, patch, selected } from "./selected.ts";
import { replay } from "./replay.ts";

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { record: { type: "boolean" }, "native-only": { type: "boolean" }, out: { type: "string" } },
});
const emit = !!values["native-only"];
assert.ok(!emit || (!values.out && !positionals.length));
assert.ok(!values.record || !positionals.length);
const chosen = selected(positionals).filter((c) => !emit || c.native);
const all: Result[] = [],
  records = [];
const controls: { file: string; smt: string }[] = [];
const times = [];
const root = import.meta.dirname;
function compare(file: string, text: string) {
  const path = join(root, file);
  if (values.record) writeFileSync(path, text);
  assert.ok(
    existsSync(path) && readFileSync(path, "utf8") === text,
    file + " changed. Inspect the source and regenerate with --record",
  );
}
const solver = emit ? undefined : version();
const sources = new Set<string>();
for (const [i, c] of chosen.entries()) {
  const id = describe(c);
  const text = await original(c);
  const info = metadata(c);
  const key = info.repo + "#" + info.sha + "/" + info.path + ":" + c.line;
  assert.ok(!sources.has(key), "Duplicate body " + id);
  sources.add(key);
  const d = definition(c, text);
  const p = check(d, i, { emitOnly: emit, requireRattle: c.native });
  assert.equal(!!p.native, !!c.native, "Unexpected backend change for " + id);
  all.push(p);
  if (emit) continue;
  const bad = definition(c, text, true);
  let failed: Refuted | undefined;
  assert.equal(bad.ensures.length, 1);
  try {
    check(bad);
  } catch (e) {
    if (!(e instanceof Refuted)) throw e;
    failed = e;
  }
  assert.ok(
    failed && failed.model && failed.query.kind === "ensures" && failed.query.label === c.control[1],
    "A failed parse, timeout, empty domain or missing model is not a control for " + id,
  );
  const control = replay(c, text, bad, failed.model);
  const file = "counterexamples/c" + i + ".smt2";
  controls.push({ file, smt: failed.query.smt });
  records.push({
    id,
    source: "https://github.com/" + info.repo + "/blob/" + info.sha + "/" + info.path + "#L" + c.line,
    sha256: info.hash,
    annotatedSha256: p.sourceHash,
    requires: p.preconditions,
    unroll: c.unroll,
    ensures: c.ensures,
    queries: p.checks.map(({ kind, verdict }) => ({ kind, verdict })),
    ...(p.native
      ? {
          translation: "verified" + i,
          paths: p.native.paths,
          anttDeclarations: p.anttDeclarations,
        }
      : {}),
    control: { given: c.control[0], refuted: c.control[1], ...control, file, sha256: hash(failed.query.smt) },
  });
  times.push({ id, elapsedMs: p.elapsedMs });
  console.log("PASS", id, p.claims, "claims", p.elapsedMs + "ms", "replayed", c.control[1]);
}
const translations = natives(all);
if (!positionals.length) {
  assert.ok(translations.length && chosen.slice(0, translations.length).every((c) => c.native));
  const rt = program(translations);
  compare("translated.rt", rt);
  console.log(hash(rt), "bench/corpus/translated.rt");
}
if (!emit) {
  const declarations = translations.length
    ? checkAnTT(header + translations.map((x) => x.proof).join("\n"))
    : 0;
  const total = {
    repositories: new Set(chosen.map((c) => metadata(c).repo)).size,
    files: new Set(chosen.map((c) => metadata(c).hash)).size,
    bodies: all.length,
    postconditions: all.reduce((n, r) => n + r.claims, 0),
    checkedQueries: all.reduce((n, r) => n + r.queries.length, 0),
    counterexamplesReplayed: controls.length,
    translations: translations.length,
    paths: translations.reduce((n, r) => n + r.paths, 0),
    anttDeclarations: declarations,
  };
  assert.equal(total.bodies, total.counterexamplesReplayed);
  const results = JSON.stringify({ solver, total, records }, null, 2) + "\n";
  const cache = resolve(root, "../../.cache/analysis");
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, "last-proofs.json"), results);
  writeFileSync(
    join(cache, "last-timings.json"),
    JSON.stringify({ solver, bun: Bun.version, times }, null, 2) + "\n",
  );
  if (!positionals.length) {
    assert.equal(total.bodies, cases.length);
    if (values.record) writeFileSync(join(root, "proofs.json"), results);
    // Models may differ across solver builds (e.g. either sign of zero).
    // Replay each new witness. Pin obligations and counts separately.
    const stable = (s: string) => JSON.parse(s, (k, v) => (k === "model" || k === "solver" ? undefined : v));
    assert.deepEqual(stable(results), stable(readFileSync(join(root, "proofs.json"), "utf8")));
  }
  if (values.out) {
    writeBundle(values.out, all);
    mkdirSync(join(values.out, "counterexamples"));
    for (const { file, smt } of controls) writeFileSync(join(values.out, file), smt);
    writeFileSync(join(values.out, "checks.json"), results);
    const edits = await Promise.all(
      chosen.map(async (c) => ({
        source: metadata(c),
        line: c.line,
        ...patch(c, await original(c)),
        text: undefined,
      })),
    );
    writeFileSync(join(values.out, "comments.json"), JSON.stringify(edits, null, 2) + "\n");
  }
  console.log(JSON.stringify(total));
}
