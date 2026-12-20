// Optional historical compatibility experiment on whole production files.
// Each version is its own control. Never execute emitted JS or any app scripts.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import ts from "ts-parser";
import { selected, original, patch } from "../corpus/selected.ts";
import { hash } from "../../src/parse.ts";

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    jobs: { type: "string", default: "2" },
    offline: { type: "boolean" },
    record: { type: "boolean" },
  },
});
const jobs = Number(values.jobs);
assert.ok(Number.isInteger(jobs) && jobs >= 1 && jobs <= 6);
const read = (p: string) => readFileSync(p, "utf8");
const here = import.meta.dirname;
const versions: string[] = JSON.parse(read(join(here, "../versions.json")));
assert.ok(positionals.every((x) => versions.includes(x)) && !(values.record && positionals.length));
const selectedVersions = versions.filter((v) => !positionals.length || positionals.includes(v));
const apps: { id: string; ref: string; files: { path: string; before: string; after: string }[] }[] =
  JSON.parse(read(join(here, "../integration/apps.json")));
const sources = [];
for (const app of apps)
  for (const file of app.files) {
    if (!file.path.endsWith(".ts")) continue;
    const cases = selected([app.id])
      .filter((c) => c.path === file.path)
      .sort((a, b) => b.line - a.line);
    const before = await original(cases[0]);
    assert.equal(hash(before), file.before);
    const info = ts.preProcessFile(before, true, true);
    if (info.importedFiles.length || info.referencedFiles.length || info.typeReferenceDirectives.length)
      continue;
    assert.ok(ts.isExternalModule(ts.createSourceFile(file.path, before, ts.ScriptTarget.Latest)), file.path);
    let after = before;
    for (const c of cases) after = patch(c, after).text;
    assert.equal(hash(after), file.after);
    sources.push({ key: app.id + "/" + file.path, before, after });
  }
const files = sources
  .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  .map((e, i) => ({ ...e, name: "s" + String(i).padStart(2, "0") + ".ts" }));
assert.equal(files.length, 13);
const ids = files.map((f) => f.name);
const byName = new Map(files.map((f) => [f.name, f]));
const output = resolve(here, "../../.cache/analysis/historical");
mkdirSync(output, { recursive: true });
const sha = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
async function run(cwd: string, cmd: string[]) {
  const proc = Bun.spawn(cmd, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    timeout: 90000,
    env: { ...process.env, LC_ALL: "C", LANG: "C", NO_COLOR: "1", NODE_OPTIONS: undefined },
  });
  const [out, err, status] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  assert.equal(proc.signalCode, null, cmd[0] + " signal " + proc.signalCode);
  return { status, log: (out + "\n" + err).trim().replaceAll("\r\n", "\n") };
}
async function test(version: string) {
  const tmp = mkdtempSync(join(tmpdir(), "ts-versions-"));
  try {
    const [major, minor] = version.split(".").map(Number);
    const cached = process.env.TS_MATRIX && join(resolve(process.env.TS_MATRIX), version);
    const dest =
      cached && existsSync(join(cached, "node_modules/typescript/package.json"))
        ? cached
        : join(tmp, "compiler");
    if (dest !== cached) {
      mkdirSync(dest);
      const r = await run(dest, [
        "npm",
        "install",
        "--prefix",
        dest,
        "--no-fund",
        "--no-audit",
        "--no-save",
        "--ignore-scripts",
        ...(values.offline ? ["--offline"] : []),
        "typescript@" + version,
      ]);
      assert.equal(r.status, 0, r.log.slice(-500));
    }
    const pkg = join(dest, "node_modules/typescript");
    const info = JSON.parse(read(join(pkg, "package.json")));
    assert.equal(info.version, version);
    const cli = join(pkg, info.bin.tsc);
    const early = /^0\.(8\.\d+|9\.0)$/.test(version);
    const target = major > 3 || (major === 3 && minor >= 8) ? "es2020" : major >= 2 ? "es2015" : undefined;
    const flags = [
      "--module",
      "commonjs",
      ...(early ? [] : ["--removeComments"]),
      ...(target ? ["--target", target] : []),
    ];
    const checks: Record<string, string> = {};
    const diagnostics: Record<string, string[]> = {};
    let passes = 0;
    async function compile(names: string[], side: "before" | "after") {
      const dir = join(tmp, "run");
      mkdirSync(dir);
      try {
        for (const name of names) writeFileSync(join(dir, name), byName.get(name)![side]);
        const result = await run(dir, ["node", "--max-old-space-size=768", cli, ...flags, ...names]);
        const emit: Record<string, string> = {};
        if (!result.status) {
          assert.ok(!/error TS\d+|(?:s\d+\.ts)\s*\(\d+,\d+\)/.test(result.log), result.log.slice(0, 500));
          for (const name of names) {
            const bytes = readFileSync(join(dir, name.replace(/\.ts$/, ".js")));
            assert.ok(bytes.length > 0);
            emit[name] = sha(bytes);
          }
        }
        const normalized = result.log.replaceAll(dir + "/", "").replace(/\(\d+,\d+\):/g, ":");
        return { status: result.status, log: normalized, emit };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    async function compare(names: string[]) {
      while (names.length) {
        passes++;
        const before = await compile(names, "before");
        const after = await compile(names, "after");
        assert.equal(after.status, before.status, version + " status changed");
        if (!before.status) {
          assert.deepEqual(after.emit, before.emit, version + " changed JS");
          assert.equal(after.log, before.log, version + " changed messages");
          Object.assign(checks, before.emit);
          return;
        }
        const list = (s: string) =>
          s
            .split("\n")
            .map((v) => v.trim())
            .filter(Boolean)
            .sort();
        assert.deepEqual(list(after.log), list(before.log), version + " diagnostics changed");
        const rejected = new Set<string>();
        for (const line of list(before.log)) {
          const m = line.match(/(?:^|\/)(s\d+\.ts)\s*:\s*(?:error\s+)?(TS\d+)?/i);
          if (!m || !names.includes(m[1])) continue;
          const code = m[2] ?? "legacy";
          (diagnostics[m[1]] ??= []).push(code);
          rejected.add(m[1]);
        }
        assert.ok(rejected.size, version + " unclassified diagnostics " + before.log.slice(0, 300));
        names = names.filter((n) => !rejected.has(n));
      }
    }
    // Very early compilers can report parse errors against the first file
    // on the command line. Keep inputs separate for those versions.
    if (major === 0) for (const name of ids) await compare([name]);
    else await compare(ids);
    assert.deepEqual([...Object.keys(checks), ...Object.keys(diagnostics)].sort(), ids);
    const row = { version, flags, passes, checks, diagnostics };
    writeFileSync(join(output, version + ".json"), JSON.stringify(row, null, 2) + "\n");
    console.log(
      version,
      Object.keys(checks).length,
      "identical files",
      Object.keys(diagnostics).length,
      "baseline diagnostics",
    );
    return row;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
let cursor = 0;
const results = new Map<string, Awaited<ReturnType<typeof test>>>();
const errors: string[] = [];
async function worker() {
  while (cursor < selectedVersions.length) {
    const version = selectedVersions[cursor++];
    try {
      results.set(version, await test(version));
    } catch (e) {
      errors.push(version);
      const log = String(e);
      writeFileSync(join(output, version + ".error.txt"), log);
      console.error(version, log.slice(0, 165));
    }
  }
}
await Promise.all(Array.from({ length: jobs }, worker));
assert.deepEqual(errors, [], "Failed versions " + errors.join(", "));
const rows = selectedVersions.map((v) => results.get(v)!);
const passed = rows.reduce((s, r) => s + Object.keys(r.checks).length, 0);
const data = {
  totals: {
    versions: rows.length,
    files: files.length,
    pairs: rows.length * files.length,
    identical: passed,
    diagnosticPairs: rows.length * files.length - passed,
  },
  files: files.map((f) => ({ name: f.name, key: f.key, before: hash(f.before), after: hash(f.after) })),
  rows,
};
const result = JSON.stringify(data, null, 2) + "\n";
writeFileSync(join(output, positionals.length ? "subset.json" : "results.json"), result);
const dest = join(here, "results.json");
if (values.record) writeFileSync(dest, result);
const reference: typeof data = JSON.parse(read(dest));
assert.deepEqual(data.files, reference.files, "File selection or contract changed");
for (const row of rows) {
  const expected = reference.rows.find((e) => e.version === row.version);
  assert.deepEqual(row, expected, "Review .cache/analysis/historical/" + row.version + ".json");
}
if (!positionals.length)
  assert.equal(hash(read(dest)), hash(result), "Review .cache/analysis/historical/results.json");
console.log(data.totals);
