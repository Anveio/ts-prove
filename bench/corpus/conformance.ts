// Compatibility probes using Microsoft's positive AND intentionally invalid
// test inputs. This is not Microsoft's conformance harness or its pass rate.
import { API, ScriptTarget, ModuleKind, JsxEmit } from "typescript/async";
import ts from "ts-parser";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, extname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { dir, git, pins, root } from "./fetch.ts";
import { parse, hash, targetOf } from "../../src/parse.ts";
import { scanText, summary, type BodyRow } from "../../src/scan.ts";

const p = pins.find((p) => p.id === "typescript")!;
const prefix = "tests/cases/conformance/";
assert.equal(git(p, ["rev-parse", "HEAD"]).trim(), p.ref);
if (!existsSync(join(dir(p), prefix))) {
  const fetch = spawnSync(
    "git",
    ["-C", dir(p), "-c", "core.hooksPath=/dev/null", "sparse-checkout", "add", "/" + prefix],
    {
      env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1", GIT_TERMINAL_PROMPT: "0" },
      timeout: 300000,
      encoding: "utf8",
    },
  );
  assert.equal(fetch.status, 0, fetch.error?.message ?? fetch.stderr);
}
const blobs = git(p, ["ls-tree", "-rz", p.ref, "--", prefix]).split("\0").filter(Boolean);
const api = new API();
const compilerOptions = {
  target: ScriptTarget.ES2022,
  module: ModuleKind.ESNext,
  jsx: JsxEmit.Preserve,
  allowJs: true,
  removeComments: true,
};
function units(file: string, text: string) {
  const marks = [
    ...text.matchAll(/^[ \t\uFEFF]*\/\/[ \t]*@filename[ \t]*:[ \t]*([^\r\n]+)(?:\r\n|\r|\n|$)/gim),
  ];
  if (!marks.length) return [{ path: file, text }];
  return marks.map((m, i) => ({
    path: m[1].trim(),
    text: text.slice(m.index! + m[0].length, marks[i + 1]?.index ?? text.length),
  }));
}
function place(file: string, text: string, rows: BodyRow[], only?: number) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const wanted = new Set(rows.filter((r) => !r.reason).map((r) => r.line + ":" + r.column));
  const positions: number[] = [];
  function visit(n: ts.Node) {
    if (ts.isFunctionLike(n) && "body" in n && n.body) {
      const c = sf.getLineAndCharacterOfPosition(n.getStart(sf));
      if (wanted.delete(c.line + 1 + ":" + (c.character + 1))) {
        const t = targetOf(n);
        assert.ok(t);
        const doc = (t as ts.Node & { jsDoc?: ts.JSDoc[] }).jsDoc?.[0];
        positions.push(doc?.getStart(sf) ?? t.getStart(sf));
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(sf);
  assert.equal(wanted.size, 0);
  for (const [i, pos] of positions.sort((a, b) => b - a).entries()) {
    if (only === undefined || only === i)
      text = text.slice(0, pos) + "/** @ensures " + i + "===" + i + " */ " + text.slice(pos);
  }
  return { text, count: positions.length };
}
const empty = () => ({
  fixtures: 0,
  virtual: 0,
  excluded: 0,
  units: 0,
  bothClean: 0,
  bothDiagnostic: 0,
  onlyParserDiagnostic: 0,
  onlyCompilerDiagnostic: 0,
  bodies: 0,
  candidates: 0,
  placementFailures: 0,
  checkedIndividually: 0,
  emitChanges: 0,
  identicalUnits: 0,
  identicalMarkers: 0,
});
type Counts = ReturnType<typeof empty>;
const categories: Record<string, Counts> = Object.create(null);
const exceptions: { path: string; unit: string; reason: string }[] = [];
const sources = createHash("sha256");
const cache = resolve(root, "../analysis");
try {
  for (const entry of blobs) {
    const [meta, path] = entry.split("\t");
    const [mode, kind, oid] = meta.split(" ");
    assert.ok(mode.startsWith("100") && kind === "blob");
    const bytes = readFileSync(join(dir(p), path));
    assert.equal(
      createHash("sha1")
        .update("blob " + bytes.length + "\0")
        .update(bytes)
        .digest("hex"),
      oid,
    );
    sources.update(path + "\0" + oid + "\n");
    const category = path.slice(prefix.length).split("/")[0];
    const current = (categories[category] ??= empty());
    current.fixtures++;
    const files = units(path, bytes.toString());
    for (const item of files) {
      const code = item.text;
      const extension = extname(item.path).toLowerCase();
      if (!/^\.[cm]?[jt]sx?$/.test(extension) || /\.d\.[cm]?ts$/i.test(item.path)) {
        current.excluded++;
        continue;
      }
      current.units++;
      if (item.path !== path) current.virtual++;
      // Never resolve a fixture's path on the host. Only its source suffix
      // controls script kind. We ignore harness options and never run emitted JS.
      const file = "unit" + extension;
      const s = summary();
      const r = scanText(file, code, s);
      const transpile = (str: string) =>
        api.transpileModule(str, { fileName: file, compilerOptions, reportDiagnostics: true });
      const output = await transpile(code);
      const compilerIssue = !!output.diagnostics?.length;
      const log = (reason: string) => exceptions.push({ path, unit: item.path, reason });
      if (compilerIssue || r.error) {
        if (compilerIssue && r.error) current.bothDiagnostic++;
        else if (compilerIssue) {
          current.onlyCompilerDiagnostic++;
          log(
            "7.1.2 transpile " +
              output
                .diagnostics!.map((d) => d.code)
                .slice(0, 4)
                .join(","),
          );
        } else {
          current.onlyParserDiagnostic++;
          log("5.9.3 parse " + r.error);
        }
        continue;
      }
      current.bothClean++;
      current.bodies += s.bodies;
      current.candidates += s.candidates;
      if (!s.candidates) continue;
      const patched = place(file, code, r.rows);
      assert.equal(patched.count, s.candidates);
      try {
        const checked = parse(file, patched.text);
        assert.equal(checked.length, patched.count);
      } catch (e) {
        // Do not conflate two bodies bound to the same name. Preserve the
        // bulk refusal and check whether either site works on its own.
        assert.match((e as Error).message, /Duplicate annotated name in the same scope/);
        current.placementFailures++;
        log("attachment " + (e as Error).message.slice(0, 140));
        for (let i = 0; i < patched.count; i++) {
          const single = place(file, code, r.rows, i);
          assert.equal(parse(file, single.text).length, 1);
          const out = await transpile(single.text);
          assert.ok(!out.diagnostics?.length && out.outputText === output.outputText);
          current.checkedIndividually++;
        }
        continue;
      }
      const annotated = await transpile(patched.text);
      if (annotated.diagnostics?.length || annotated.outputText !== output.outputText) {
        current.emitChanges++;
        log("emit changed");
        continue;
      }
      current.identicalUnits++;
      current.identicalMarkers += patched.count;
    }
  }
} finally {
  await api.close();
}
const totals = empty();
for (const row of Object.values(categories))
  for (const k of Object.keys(row) as (keyof Counts)[]) totals[k] += row[k];
assert.equal(
  totals.units,
  totals.bothClean + totals.bothDiagnostic + totals.onlyCompilerDiagnostic + totals.onlyParserDiagnostic,
);
console.log(totals);
const report =
  JSON.stringify(
    { repo: p.repo, ref: p.ref, prefix, sources: sources.digest("hex"), totals, categories, exceptions },
    null,
    2,
  ) + "\n";
writeFileSync(join(cache, "conformance.json"), report);
const path = join(import.meta.dirname, "conformance.json");
if (process.argv.includes("--record")) writeFileSync(path, report);
assert.equal(hash(report), hash(readFileSync(path, "utf8")), "Syntax compatibility changed");
assert.equal(totals.emitChanges, 0, "Comments changed emit on a syntax-clean fixture");
