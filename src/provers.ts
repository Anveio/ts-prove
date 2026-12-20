import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { Definition } from "./ir.ts";
import { modelRequest } from "./model.ts";
import { type Query } from "./smt.ts";

const tool = (name: string, file: string) => {
  const given = process.env[name];
  if (given) return resolve(given);
  const path = resolve(import.meta.dirname, "..", file);
  return existsSync(path) ? path : name.toLowerCase();
};
function z3(args: string[], input?: string) {
  const z = tool("Z3", ".tools/z3/bin/z3");
  const r = spawnSync(z, args, { input, encoding: "utf8", timeout: 310000, maxBuffer: 2 ** 20 });
  if (r.error) throw Error("Z3 unavailable or timed out. Run bun run setup:z3. " + r.error.message);
  if (r.status !== 0 || r.stderr.trim()) throw Error("Z3 failed. " + (r.stdout + r.stderr).slice(0, 450));
  return r.stdout.trim();
}
export function version() {
  return z3(["--version"]);
}
export function solve(smt: string): "sat" | "unsat" {
  const out = z3(["-in", "-smt2", "-T:300", "-memory:1024"], smt);
  if (out !== "sat" && out !== "unsat") throw Error("Z3 did not decide the obligation. " + out.slice(0, 400));
  return out;
}
// The inventory compares many small, fully concrete test vectors. Reset all
// solver state between them and require exactly one answer for each input.
export function solveSamples(inputs: string[]) {
  const out = z3(["-in", "-smt2", "-T:120", "-memory:1024"], inputs.join("\n(reset)\n"));
  const answers = out.split(/\s+/);
  if (answers.length !== inputs.length || answers.some((x) => x !== "sat" && x !== "unsat"))
    throw Error("Incomplete concrete test batch. " + out.slice(0, 250));
  return answers;
}
export function counterexample(d: Definition, q: Query) {
  const request = modelRequest(d, q);
  return request.decode(z3(["-in", "-smt2", "-T:60", "-memory:1024"], request.smt));
}
export const project = '{"name":"contracts","native-extensions":["nat"]}\n';
export function checkAnTT(proof: string) {
  const dir = mkdtempSync(join(tmpdir(), "ts-prove-antt-"));
  try {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "antt-project.json"), project);
    writeFileSync(join(dir, "src/Lib.antt"), proof);
    const r = spawnSync(
      tool("ANTT", ".tools/rattle/antt/target/debug/antt"),
      ["check", "--no-cache", "src"],
      { encoding: "utf8", cwd: dir, timeout: 120000 },
    );
    if (r.error) throw Error("AnTT unavailable or timed out. Run bun run setup:antt. " + r.error.message);
    const log = r.stdout + r.stderr;
    const main = log.match(
      /^src\/Lib\.antt: ([1-9]\d*) declaration\(s\) admitted, 0 rejected, 0 with holes\s*$/m,
    );
    const total = log.match(
      /^antt-project\.json: 1 library checked together: 1 module\(s\), ([1-9]\d*) declaration\(s\) admitted, 0 not,/m,
    );
    if (r.status !== 0 || !main || !total || main[1] !== total[1])
      throw Error("AnTT rejected the proof.\n" + log.slice(0, 1500));
    return Number(main[1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
