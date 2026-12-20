import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { Definition } from "./ir.ts";
import { withValues, type Query } from "./smt.ts";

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
  const out = z3(["-in", "-smt2", "-T:300"], smt);
  if (out !== "sat" && out !== "unsat") throw Error("Z3 did not decide the obligation. " + out.slice(0, 400));
  return out;
}
function decode(s: string) {
  if (s === "true" || s === "false") return s;
  const v = new DataView(new ArrayBuffer(8));
  v.setBigUint64(0, BigInt("0x" + s.slice(2)));
  const n = v.getFloat64(0);
  return Object.is(n, -0) ? "-0" : String(n);
}
export function counterexample(d: Definition, q: Query) {
  const output = z3(["-in", "-smt2", "-T:60"], withValues(d, q));
  if (!output.startsWith("sat\n")) throw Error("No model returned");
  const matches = [...output.matchAll(/\(out(\d+)\s+(true|false|#x[0-9a-fA-F]{16})\)/g)];
  let k = 0;
  const next = () => {
    const m = matches[k];
    if (!m || Number(m[1]) !== k) throw Error("Malformed model");
    ++k;
    return decode(m[2]);
  };
  const entries = d.params.map((p) => {
    const value = next();
    return [p.name, p.sort === "unknown" && next() === "false" ? "<non-number>" : value];
  });
  if (q.kind !== "returns") entries.push(["result", next()]);
  return Object.fromEntries(entries) as Record<string, string>;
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
