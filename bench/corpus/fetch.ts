// Fetch only the selected production trees. Never install or run packages from the corpus.
import { mkdirSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";

export type Pin = { id: string; repo: string; ref: string; roots: string[] };
export const pins: Pin[] = JSON.parse(readFileSync(resolve(import.meta.dirname, "pins.json"), "utf8"));
export const root = resolve(import.meta.dirname, "../../.cache/corpus");
export const dir = (p: Pin) => resolve(root, p.id + "-" + p.ref);
const options = {
  env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1" },
  timeout: 300000,
};
export function git(p: Pin, args: string[]) {
  const r = spawnSync("git", ["-C", dir(p), ...args], {
    ...options,
    encoding: "utf8",
    maxBuffer: 64 * 1024 ** 2,
  });
  if (r.error || r.status !== 0) throw r.error ?? Error(p.id + " " + r.stderr.slice(-800));
  return r.stdout;
}
async function run(p: Pin, args: string[]) {
  return new Promise<void>((ok, fail) => {
    const cmd = spawn("git", ["-C", dir(p), "-c", "core.hooksPath=/dev/null", ...args], {
      ...options,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let error = "";
    cmd.stderr.on("data", (chunk) => {
      error = (error + chunk).slice(-800);
    });
    cmd.on("error", fail);
    cmd.on("close", (status) => (status === 0 ? ok() : fail(Error(p.id + ": " + error))));
  });
}
export async function fetchPin(p: Pin) {
  assert.match(p.id, /^[a-z0-9-]+$/);
  assert.match(p.repo, /^[\w.-]+\/[\w.-]+$/);
  assert.match(p.ref, /^[a-f0-9]{40}$/);
  assert.ok(
    p.roots.length && p.roots.every((v) => /^[\w./-]+$/.test(v) && !v.includes("..") && !v.startsWith("/")),
  );
  const url = "https://github.com/" + p.repo + ".git";
  mkdirSync(dir(p), { recursive: true });
  if (!existsSync(resolve(dir(p), ".git"))) {
    await run(p, ["init", "-q"]);
    await run(p, ["remote", "add", "origin", url]);
  }
  assert.equal(git(p, ["remote", "get-url", "origin"]).trim(), url);
  if (!existsSync(resolve(dir(p), ".git/shallow"))) {
    await run(p, ["fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none", "origin", p.ref]);
  }
  const specs = p.roots.map((r) => "/" + r);
  await run(p, ["sparse-checkout", "set", "--no-cone", ...specs]);
  await run(p, ["checkout", "-q", "--detach", p.ref]);
  assert.equal(git(p, ["rev-parse", "HEAD"]).trim(), p.ref);
  for (const path of p.roots) assert.ok(existsSync(resolve(dir(p), path)), p.id + " missing " + path);
}
if (import.meta.main) {
  const ids = process.argv.slice(2);
  const todo = pins.filter((p) => !ids.length || ids.includes(p.id));
  assert.ok(todo.length && (!ids.length || todo.length === new Set(ids).size), "Unknown project id");
  const errors: string[] = [];
  async function next() {
    while (todo.length) {
      const p = todo.shift()!;
      try {
        await fetchPin(p);
        console.log("READY", p.id, p.ref.slice(0, 10));
      } catch (e) {
        errors.push(p.id);
        console.error("FAIL", p.id, (e as Error).message);
      }
    }
  }
  await Promise.all(Array.from({ length: 3 }, () => next()));
  assert.deepEqual(errors, []);
}
