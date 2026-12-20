// The normal build never runs the applications. This opt-in experiment
// uses only pinned inputs and installs test tools separately from the apps.
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  readdirSync,
  lstatSync,
} from "node:fs";
import { basename, join } from "node:path";
import { execFileSync } from "node:child_process";
import { parse, hash } from "../../src/parse.ts";
import { pins } from "../corpus/fetch.ts";
import { describe, metadata, patch, selected } from "../corpus/selected.ts";
import { substitute, target, type Change } from "./changes.ts";

export const profiles: Record<string, [string, string[]]> = {
  is: ["is", ["source", "test", "tsconfig.json", "readme.md"]],
  ky: ["ky", ["source", "test", "tsconfig.json", "tsconfig.test.json", "tsconfig.dist.json"]],
  reselect: ["reselect", ["src", "test", "vitest.config.mts", "tsconfig.json", "bench"]],
  redux: [
    "v4",
    ["src", "test", "vitest.config.mts", "tsconfig.json", "tsconfig.base.json", "tsconfig.test.json"],
  ],
  toolkit: ["v4", ["src", "test", "tests", "fixtures", "tsconfig.json", "vitest.config.mts"]],
  radashi: ["v2", ["src", "tests", "test", "tsconfig.json", "vitest.config.ts"]],
  three: ["three", ["src", "test/unit", "test/libs", "test/qunit", "examples/textures/uv_grid_opengl.jpg"]],
};
export const modes = ["before", "after", "edit"] as const;
export type Mode = (typeof modes)[number];
export const read = (path: string) => readFileSync(path, "utf8");
export const json = (path: string, data: unknown) =>
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
export function install(root: string, kit: string) {
  const dir = join(root, "deps", kit);
  if (existsSync(join(dir, "node_modules"))) return dir;
  mkdirSync(dir, { recursive: true });
  const lock = JSON.parse(read(join(import.meta.dirname, "locks", kit + ".json")));
  for (const [k, v] of Object.entries(lock.packages)) {
    if (!k) continue;
    const p = v as { resolved: string; integrity: string };
    assert.match(p.resolved, /^https:\/\/registry\.npmjs\.org\//);
    assert.match(p.integrity, /^sha(1|256|512)-/);
  }
  json(join(dir, "package.json"), {
    name: "integration-" + kit,
    version: "0.0.0",
    private: true,
    ...lock.packages[""],
  });
  json(join(dir, "package-lock.json"), lock);
  execFileSync("npm", ["ci", "--ignore-scripts", "--no-fund", "--no-audit", "--loglevel=error"], {
    cwd: dir,
    timeout: 300000,
  });
  return dir;
}
function checkout(dir: string, id: string, roots: string[]) {
  const p = pins.find((p) => p.id === id)!;
  assert.match(p.repo, /^[\w.-]+\/[\w.-]+$/);
  assert.match(p.ref, /^[\da-f]{40}$/);
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", dir, "-c", "core.hooksPath=/dev/null", "-c", "advice.detachedHead=false", ...args],
      {
        encoding: "utf8",
        timeout: 300000,
        env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1", GIT_TERMINAL_PROMPT: "0" },
      },
    );
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/" + p.repo + ".git");
  git("config", "remote.origin.promisor", "true");
  git("config", "remote.origin.partialclonefilter", "blob:none");
  git("fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none", "origin", p.ref);
  git("sparse-checkout", "set", "--no-cone", "/package.json", ...roots.map((r) => "/" + r));
  git("checkout", "--quiet", "--detach", p.ref);
  assert.equal(git("rev-parse", "HEAD").trim(), p.ref);
  assert.equal(git("status", "--porcelain"), "");
  return p;
}
export function stage(root: string, change: Change) {
  const c = target(change),
    id = c.project;
  const [kit, paths] = profiles[id];
  const tools = install(root, kit);
  const source = join(root, "source", id);
  const pin = checkout(source, id, paths);
  const cases = selected([id]);
  const dir = join(root, "run", id);
  const files = [];
  let claims = 0;
  const entries = (readdirSync(source, { recursive: true }) as string[]).sort();
  for (const p of entries)
    assert.ok(!lstatSync(join(source, p)).isSymbolicLink(), "Unexpected symlink in " + id);
  for (const mode of modes) {
    const cwd = join(dir, mode);
    cpSync(source, cwd, { recursive: true, filter: (p) => basename(p) !== ".git" });
    symlinkSync(join(tools, "node_modules"), join(cwd, "node_modules"), "dir");
  }
  for (const path of new Set(cases.map((a) => a.path))) {
    const original = read(join(source, path));
    let text = original;
    const edits = cases.filter((a) => a.path === path).sort((a, b) => b.line - a.line);
    for (const a of edits) {
      assert.equal(hash(original), metadata(a).hash);
      const result = patch(a, text);
      assert.equal(result.text.replace(result.comments[0], ""), text);
      text = result.text;
      claims += a.ensures.length;
    }
    const defs = parse(path, text);
    assert.equal(defs.length, edits.length);
    for (const a of edits)
      assert.ok(defs.some((d) => d.ensures.map((e) => e.label).join("\n") === a.ensures.join("\n")));
    const modified = c.path === path ? substitute(text, change) : text;
    writeFileSync(join(dir, "after", path), text);
    writeFileSync(join(dir, "edit", path), modified);
    files.push({
      path,
      cases: edits.map(describe),
      before: hash(original),
      after: hash(text),
      edit: hash(modified),
    });
  }
  assert.equal(files.filter((r) => r.edit !== r.after).length, 1);
  return { id, repo: pin.repo, ref: pin.ref, kit, bodies: cases.length, claims, files };
}
