import assert from "node:assert/strict";
import type { Option } from "../../src/types.ts";
import type { Definition, Kind, Sort, Expr } from "../../src/ir.ts";
import { fresh, slot } from "../../src/aggregate.ts";
import { queries } from "../../src/smt.ts";
import type { Observation } from "./evaluator.ts";

// Stable, inert identity tokens for the ten JS tags in the checker model.
const object = {},
  array: never[] = [],
  fn = () => {},
  symbol = Symbol("s");
export const tokens: unknown[] = [object, array, fn, symbol];
const pools: Record<Kind, unknown[]> = {
  number: [
    0,
    -0,
    1,
    -1,
    0.5,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    5e-324,
    Number.MAX_VALUE,
    2 ** 31,
    2 ** 32 - 1,
    Number.MAX_SAFE_INTEGER,
    2 ** 53,
    -2.5,
    42,
    -1e308,
    0.1,
  ],
  string: [
    "",
    "a",
    "0",
    "😀",
    "\ud800",
    "a\u0000b",
    "a\r\nb",
    "@",
    "length",
    "false",
    "undefined",
    "x".repeat(105),
  ],
  boolean: [false, true],
  null: [null],
  undefined: [undefined],
  bigint: [0n, 1n, -1n, 9n, -17n, 2n ** 79n],
  object: [object],
  array: [array],
  function: [fn],
  symbol: [symbol],
};
function value(x: Expr) {
  switch (x.op) {
    case "true":
      return true;
    case "false":
      return false;
    case "literal":
      return x.value!;
    case "string":
      return x.text!;
    case "bigint":
      return BigInt(x.text!);
    case "null":
      return null;
    case "undefined":
      return undefined;
    default:
      throw Error("Unexpected typed literal " + x.op);
  }
}
function samples(domain: Option[]) {
  const columns = domain.map(({ kind, value: v }) =>
    v ? (value(v) === 0 ? [0, -0] : [value(v)]) : pools[kind],
  );
  const pool: unknown[] = [];
  for (let i = 0; i < Math.max(...columns.map((c) => c.length)); i++)
    for (const c of columns) {
      if (i < c.length && !pool.some((v) => Object.is(v, c[i]))) pool.push(c[i]);
    }
  return pool;
}
export function inputs(domains: Option[][]) {
  const choices = domains.map(samples);
  const out: unknown[][] = [];
  function add(xs: unknown[]) {
    if (!out.some((old) => old.every((v, i) => Object.is(v, xs[i])))) out.push(xs);
  }
  // Diagonal, rotating and reversed passes exercise both aliases and unequal inputs.
  for (let t = 0; t < Math.min(48, Math.max(1, ...choices.map((p) => p.length))); t++) {
    add(choices.map((p) => p[t % p.length]));
    if (choices.length > 1) {
      add(choices.map((p, j) => p[(t + j) % p.length]));
      add(choices.map((p, j) => p[j % 2 ? p.length - 1 - (t % p.length) : t % p.length]));
    }
  }
  assert.ok(out.length);
  return out;
}
const whole = (n: bigint) => (n < 0n ? "(- " + -n + ")" : String(n));
export function encode(v: unknown, sort: Sort) {
  const boxed = sort === "unknown";
  if (v === null || v === undefined) {
    assert.ok(boxed || sort === (v === null ? "null" : "undefined"));
    return v === null ? "VNull" : "VUndef";
  }
  const tagged = (name: string, data: string) => (boxed ? "(V" + name + " " + data + ")" : data);
  assert.ok(boxed || typeof v === sort);
  if (typeof v === "number") {
    const buf = Buffer.alloc(8);
    if (Number.isNaN(v)) buf.writeBigUInt64BE(0x7ff8000000000000n);
    else buf.writeDoubleBE(v);
    return tagged("Num", "((_ to_fp 11 53) #x" + buf.toString("hex") + ")");
  }
  if (typeof v === "string") {
    const s = Buffer.from(v, "utf16le");
    const chars = [];
    for (let i = 0; i < s.length; i += 2) chars.push("(seq.unit (_ bv" + s.readUInt16LE(i) + " 16))");
    return tagged(
      "Str",
      chars.length > 1 ? "(seq.++ " + chars.join(" ") + ")" : (chars[0] ?? "(as seq.empty Units)"),
    );
  }
  if (typeof v === "bigint") return tagged("Big", whole(v));
  if (typeof v === "boolean") return tagged("Bool", String(v));
  if (v === object) return "(VObj 1)";
  if (v === array) return "(VArr 1)";
  if (v === fn) return "(VFn 1)";
  if (v === symbol) return "(VSym 1)";
  throw Error("No test encoding");
}
// Compare every concrete own member. A newly created data object must have
// its own reference ID. Input object and array tokens remain distinct.
function same(term: string, e: Expr, actual: any): string {
  // Matching the keys does not imply matching member types. A conditional
  // may return {error:undefined} on one side and {error:{...}} on the other.
  const kind = actual === null ? "null" : typeof actual;
  if (e.sort !== "unknown" && e.sort !== kind) return "false";
  if (actual === null || typeof actual !== "object" || actual === object || actual === array)
    return "(= " + term + " " + encode(actual, e.sort) + ")";
  const tag = Array.isArray(actual) ? "VArr" : "VObj";
  const possibilities: string[] = [];
  function visit(v: Expr) {
    if (v.op === "if") {
      visit(v.args[1]);
      visit(v.args[2]);
      return;
    }
    if (!fresh(v) || Array.isArray(actual) !== (v.op === "newArray")) return;
    if (JSON.stringify(Object.keys(actual)) !== JSON.stringify(v.keys)) return;
    const parts = ["(= " + term + " (" + tag + " (- " + v.value + ")))"];
    for (const [i, key] of v.keys!.entries()) parts.push(same(slot(v, i), v.args[i], actual[key]));
    possibilities.push("(and " + parts.join(" ") + ")");
  }
  visit(e);
  return possibilities.length ? "(or " + possibilities.join(" ") + ")" : "false";
}
export function ground(d: Definition) {
  assert.ok(!d.requires.length && !d.ensures.length);
  const work = queries(d);
  const lines = work[0].smt.trim().split("\n");
  assert.equal(lines.pop(), "(check-sat)");
  const domain: string[] = [];
  // Move every input restriction into the tested conjunction. An illegal input
  // cannot obtain a vacuous pass by making the query inconsistent.
  const template = lines.filter((line) => {
    if (!line.startsWith("(assert ")) return true;
    assert.ok(line.endsWith(")"));
    domain.push(line.slice(8, -1));
    return false;
  });
  function goal(kind: "returns" | "bound") {
    const query = work.find((q) => q.kind === kind);
    if (!query) return "true";
    const test = query.smt.match(/\(assert \(not (\w+)\)\)\n\(check-sat\)\n$/);
    assert.ok(test);
    return test[1];
  }
  const normal = goal("returns"),
    bounded = goal("bound");
  return (args: unknown[], observation: Observation) => {
    let bound = 0;
    const source = template.map((line) =>
      line.replace(/^\(declare-const (x(\d+)) (\w+)\)$/, (_m, n, i, sort) => {
        bound++;
        return (
          "(define-fun " + n + " () " + sort + " " + encode(args[Number(i)], d.params[Number(i)].sort) + ")"
        );
      }),
    );
    assert.equal(bound, d.params.length);
    const expected = [...domain, observation.kind === "bound" ? "(not " + bounded + ")" : bounded];
    if (observation.kind !== "bound")
      expected.push(observation.kind === "throw" ? "(not " + normal + ")" : normal);
    if (observation.kind === "value") expected.push(same("result", d.body, observation.value));
    return [...source, "(assert (not (and " + expected.join(" ") + ")))", "(check-sat)", ""].join("\n");
  };
}
