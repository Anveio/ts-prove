// Run in a disposable checkout. This is the only opt-in command that runs
// whole upstream test files and their toolchains. See README.md.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join, resolve, dirname, relative } from "node:path";
import { parseArgs } from "node:util";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { hash } from "../../src/parse.ts";
import { changes, target } from "./changes.ts";
import { install, stage, modes, json, read, type Mode } from "./paired.ts";

const { values, positionals: ids } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    "run-upstream-tests": { type: "boolean" },
    record: { type: "boolean" },
  },
});
assert.ok(values["run-upstream-tests"], "Read bench/integration/README.md before using --run-upstream-tests");
assert.ok(!values.record || !ids.length, "Record only a complete run");
assert.ok(
  ids.every((k) => changes.some((c) => target(c).project === k)),
  "Unknown project",
);
const output = resolve(import.meta.dirname, "../../.cache/analysis");
mkdirSync(output, { recursive: true });
// A separate temp root prevents Vite walking into the host project config.
const root = mkdtempSync(join(realpathSync(tmpdir()), "ts-prove-apps-"));
const env = process.env,
  here = import.meta.dirname;
const CHROME =
  env.CHROME ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : (Bun.which("google-chrome") ?? Bun.which("chromium")));
type Row = [string, string];
type Result = { rows: Row[]; files: number; runtime: string; requests?: Row[] };
type Vitest = {
  numTotalTests: number;
  testResults: { name: string; assertionResults: { fullName: string; status: string }[] }[];
};
const sort = (a: Row, b: Row) =>
  a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
const digest = (rows: Row[]) => hash(JSON.stringify([...rows].sort(sort)));
const nodePath = env.NODE_BINARY ?? Bun.which("node") ?? "node";
const tool = join(root, "bin");
mkdirSync(tool);
function copyNode(bin: string, name: string) {
  const actual = execFileSync(bin, ["-p", "process.execPath"], { encoding: "utf8" }).trim();
  const dest = join(tool, name);
  if (!existsSync(dest)) copyFileSync(actual, dest);
  return dest;
}
const node = copyNode(nodePath, "node");
const version = (bin: string) => execFileSync(bin, ["--version"], { encoding: "utf8" }).trim();
const common = {
  CI: "1",
  TZ: "UTC",
  LANG: "en_US.UTF-8",
  PATH: tool + ":/usr/bin:/bin",
  USER: "test",
  NO_COLOR: "1",
};
function browser(cwd: string): Result {
  assert.ok(CHROME, "Set CHROME to a Chrome or Chromium executable");
  const lib = install(root, "browser");
  const text = execFileSync(node, [join(here, "browser.mjs"), cwd, lib, CHROME], {
    cwd,
    encoding: "utf8",
    timeout: 330000,
    maxBuffer: 32 * 1024 ** 2,
    env: { ...common, HOME: cwd, TMPDIR: cwd },
  });
  const { rows, requests, version } = JSON.parse(text);
  return { rows, requests, runtime: "Chrome " + version, files: 1 };
}
// On macOS also isolate each Node worker from user files and networking.
// Elsewhere run only inside an already isolated test environment.
function sandbox(cwd: string, modules: string) {
  if (process.platform !== "darwin") return [];
  const ancestors = new Set<string>();
  for (let path of [cwd, modules, tool]) {
    while (dirname(path) !== path) {
      path = dirname(path);
      ancestors.add(path);
    }
  }
  const literal = (x: string) => "(literal " + JSON.stringify(x) + ")";
  const sub = (x: string) => "(subpath " + JSON.stringify(x) + ")";
  return [
    "/usr/bin/sandbox-exec",
    "-p",
    [
      "(version 1)(allow default)(deny network*)",
      '(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders"))',
      "(allow file-read-metadata " + [...ancestors].map(literal).join(" ") + ")",
      "(allow file-read* " + [cwd, tool, modules].map(sub).join(" ") + ")",
      "(deny file-write*)",
      "(allow file-write* " +
        [cwd, ...[".cache", ".vite", ".vite-temp"].map((k) => join(modules, k))].map(sub).join(" ") +
        ' (literal "/dev/null"))',
    ].join("\n"),
  ];
}
function run(id: string, mode: Mode): Result {
  const cwd = join(root, "run", id, mode);
  if (id === "three") return browser(cwd);
  const bin = id === "is" ? copyNode(env.NODE24 ?? nodePath, "node24") : node;
  const runtime = "Node " + version(bin);
  if (id === "is") assert.match(runtime, /^Node v2[24]\./, "Use NODE24=/path/to/node for @sindresorhus/is");
  const tmp = join(cwd, ".tmp"),
    modules = realpathSync(join(cwd, "node_modules"));
  mkdirSync(tmp);
  mkdirSync(join(modules, ".cache/ava"), { recursive: true });
  const args =
    id === "is"
      ? ["--experimental-transform-types", "--test", "--test-reporter=tap", "test/test.ts"]
      : id === "ky"
        ? ["node_modules/ava/entrypoints/cli.mjs", "--tap", "--no-cache", "test/retry-decisions.ts"]
        : [
            "node_modules/vitest/vitest.mjs",
            "run",
            "--no-cache",
            "--maxWorkers=3",
            ...(id === "radashi"
              ? [
                  "--reporter=json",
                  "--outputFile=summary-tests.json",
                  "--minWorkers=1",
                  "--typecheck.enabled=false",
                ]
              : ["--reporter=default", "--reporter=json", "--outputFile.json=summary-tests.json"]),
            ...(id === "toolkit"
              ? ["src/"]
              : id === "redux"
                ? ["--pool=threads"]
                : id === "reselect"
                  ? ["--pool=forks"]
                  : []),
          ];
  const [program, ...params] = [...sandbox(cwd, modules), bin, ...args];
  const result = spawnSync(program, params, {
    cwd,
    encoding: "utf8",
    timeout: 420000,
    maxBuffer: 64 * 1024 ** 2,
    env: { ...common, HOME: tmp, TMPDIR: tmp, TMP: tmp, VITEST_MAX_THREADS: "2", VITEST_MIN_THREADS: "1" },
  });
  if (result.error) throw result.error;
  const label = id + " " + mode;
  const log = result.stdout + "\n" + result.stderr;
  writeFileSync(join(output, id + "-" + mode + ".log"), log);
  assert.ok(!result.signal && [0, 1].includes(result.status ?? -1), label + " " + log.slice(-700));
  assert.ok(!/Unhandled (Error|Rejection)|Uncaught Exception/.test(log), label + " had a runner error");
  let rows: Row[],
    files = 1;
  if (id === "is" || id === "ky") {
    rows = [...result.stdout.matchAll(/^(not )?ok \d+ - (.+)$/gm)].map((r) => [
      r[2],
      r[1] ? "failed" : "passed",
    ]);
    assert.equal(rows.length, Number(/^# tests (\d+)$/m.exec(result.stdout)?.[1]), label);
    assert.equal(
      rows.filter(([, v]) => v === "failed").length,
      Number(/^# fail (\d+)$/m.exec(result.stdout)?.[1]),
      label,
    );
  } else {
    const path = join(cwd, "summary-tests.json");
    assert.ok(existsSync(path), label + " " + log.slice(-800));
    const summary: Vitest = JSON.parse(read(path));
    files = summary.testResults.length;
    rows = summary.testResults.flatMap((t) =>
      t.assertionResults.map((r): Row => [relative(cwd, t.name) + " / " + r.fullName, r.status]),
    );
    assert.equal(rows.length, summary.numTotalTests);
  }
  assert.ok(rows.length > 0, label);
  assert.equal(result.status, rows.some(([, v]) => v === "failed") ? 1 : 0, label + " " + log.slice(-700));
  return { rows, files, runtime };
}
function counts(rows: Row[]) {
  const count = (k: string) => rows.filter(([, s]) => s === k).length;
  const ret = {
    passed: count("passed"),
    failed: count("failed"),
    skipped: count("skipped"),
    todo: count("todo"),
  };
  assert.ok(ret.passed);
  assert.equal(rows.length, ret.passed + ret.failed + ret.skipped + ret.todo);
  return ret;
}
const reports = [],
  observations = [];
try {
  for (const change of changes) {
    const id = target(change).project;
    if (ids.length && !ids.includes(id)) continue;
    const info = stage(root, change);
    console.log("Testing", id, info.ref.slice(0, 8));
    const [before, after, edit] = modes.map((mode) => {
      const result = run(id, mode);
      result.rows.sort(sort);
      const c = counts(result.rows);
      console.log(mode, c.passed, "passed,", c.failed, "failed,", c.skipped, "skipped,", c.todo, "todo");
      return result;
    });
    assert.equal(before.files, after.files);
    assert.equal(after.files, edit.files);
    assert.equal(counts(before.rows).failed, 0);
    assert.deepEqual(after.rows, before.rows, id + " changed with comments");
    const coverage = (r: Result) => r.rows.map(([k, s]) => [k, s === "failed" ? "passed" : s]).sort();
    assert.deepEqual(coverage(edit), coverage(after), id + " test identities or exclusions changed");
    let resources;
    if (id === "three") {
      const [a, b, c] = [before, after, edit].map((x, i) => {
        const path = "/" + info.files[0].path;
        assert.deepEqual(
          x.requests!.filter(([k]) => k === path),
          [[path, info.files[0][modes[i]]]],
        );
        return x.requests!.filter(([k]) => k !== path).sort(sort);
      });
      assert.deepEqual(a, b);
      assert.deepEqual(a, c);
      resources = { requests: a.length + 1, unchanged: a.length };
    }
    const failed = edit.rows.filter(([, s]) => s === "failed").map(([key]) => key);
    const row = {
      ...info,
      experiment: change.id,
      runnerEntries: before.files,
      baseline: counts(before.rows),
      before: digest(before.rows),
      after: digest(after.rows),
      edit: digest(edit.rows),
      failed,
      ...(resources ? { resources } : {}),
    };
    reports.push(row);
    observations.push({
      runtime: before.runtime,
      ...row,
      caseHashes: before.rows.map(([k, status]) => [hash(k), status]),
    });
  }
  const subset = ids.length ? "-subset" : "";
  const file = join(here, "apps.json");
  json(join(output, "apps" + subset + ".json"), observations);
  if (values.record) json(file, reports);
  const saved = JSON.parse(read(file)).filter((r: { id: string }) => !ids.length || ids.includes(r.id));
  assert.deepEqual(reports, saved);
  console.log("Matched upstream observations for", reports.length, "projects");
} finally {
  rmSync(root, { recursive: true, force: true });
}
