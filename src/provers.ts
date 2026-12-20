import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { Definition, Expr } from "./ir.ts";
import { units } from "./smt-values.ts";
import { modelRequest } from "./model.ts";
import { type Query } from "./smt.ts";
import { bits } from "./numbers.ts";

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
// Mixed Float64 multiplication and JS word conversions can exhaust
// memory with Z3's default strategy. Simplify before and after eliminating
// floating-point terms. Only the decision procedure changes, never the query.
export function strategy(smt: string) {
  if (
    !smt.startsWith("(set-logic QF_FPBV)") ||
    !smt.includes("(define-fun word ") ||
    !smt.includes("(fp.mul ")
  )
    return smt;
  return smt.replace(
    /\(check-sat\)\n$/,
    "(check-sat-using (or-else (then simplify solve-eqs fpa2bv simplify solve-eqs bit-blast sat fail-if-undecided) smt))\n",
  );
}
export function solve(smt: string): "sat" | "unsat" {
  const out = z3(["-in", "-smt2", "-T:300", "-memory:1024"], smt);
  if (out !== "sat" && out !== "unsat") throw Error("Z3 did not decide the obligation. " + out.slice(0, 400));
  return out;
}
// A heuristic can find a witness or fall back to the unrestricted query.
// Only the unrestricted proof may establish success.
export function foundWitness(smt: string) {
  const answer = z3(["-in", "-smt2", "-T:4", "-memory:1024"], smt);
  if (!["sat", "unsat", "unknown", "timeout"].includes(answer))
    throw Error("Unexpected Z3 sample output " + answer.slice(0, 120));
  return answer === "sat";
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
// A common loop-limit witness is an empty string or zero counter and
// a large requested length. This fast path may demonstrate a feasible ninth
// iteration. An unsatisfiable sample never establishes the universal bound.
export function loopWitness(q: Query, d: Definition) {
  if (q.kind !== "bound" || !d.params.length || d.fields?.length) return;
  const attempts: [number, string][] = [
    [42, ""],
    [0, ""],
    [-1, ""],
  ];
  // Repeat literal delimiters and plain characters on both sides of the
  // budget. This covers scans in either direction without assuming progress.
  if (d.params.some((p) => p.sort === "string" || p.kinds?.includes("string"))) {
    const limit = (d.unroll ?? 8) + 1;
    const alphabet = new Set(["x", " "]);
    const seen = new Set<Expr>();
    function visit(e: Expr) {
      if (seen.has(e)) return;
      seen.add(e);
      if (e.op === "string" && e.text?.length === 1 && alphabet.size < 7) alphabet.add(e.text);
      if (e.op === "literal" && e.value! >= 9 && e.value! <= 126 && alphabet.size < 6)
        alphabet.add(String.fromCharCode(e.value!));
      e.args.forEach(visit);
    }
    if (d.bounded) visit(d.bounded);
    for (const c of alphabet) {
      const word = c.repeat(limit + 1);
      attempts.push([0, word], [limit, word], [limit + 1, word], [0, c.repeat(limit * 2 + 2)]);
    }
    for (const a of alphabet)
      for (const b of alphabet)
        if (a !== b && attempts.length < 80) attempts.push([limit + 1, a.repeat(limit) + b]);
  }
  for (const [n, word] of attempts) {
    const smt = q.smt.replace(
      /^\(declare-const (x(\d+)) (Float64|Units|Bool|Int|JS)\)$/gm,
      (_, id, i, sort) => {
        const p = d.params[Number(i)];
        const empty = units(word, q.stringUnit !== undefined);
        const fallback = p.kinds?.includes("string")
          ? "(VStr " + empty + ")"
          : p.sort === "null"
            ? "VNull"
            : p.sort === "undefined"
              ? "VUndef"
              : "(VNum " + bits(n) + ")";
        const value =
          sort === "Float64"
            ? bits(n)
            : sort === "Units"
              ? empty
              : sort === "Bool"
                ? "false"
                : sort === "Int"
                  ? "0"
                  : fallback;
        return "(define-fun " + id + " () " + sort + " " + value + ")";
      },
    );
    if (smt !== q.smt && foundWitness(smt)) return { ...q, smt };
  }
}
export function counterexample(d: Definition, q: Query, stringLimit?: number) {
  const request = modelRequest(d, q, stringLimit);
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
