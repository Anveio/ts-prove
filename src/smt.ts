import { slot } from "./aggregate.ts";
import { dictionary, lengthPlan } from "./lengths.ts";
import {
  storage,
  is,
  extendedDefinitions,
  lengthDefinitions,
  membership,
  valueTerm,
  bigTerm,
  equalTerm,
} from "./smt-values.ts";
import { indexWidth, type Definition, type Expr } from "./ir.ts";

export type Query = {
  kind: "domain" | "bound" | "access" | "returns" | "ensures";
  line: number;
  label: string;
  expect: "sat" | "unsat";
  smt: string;
  stringUnit?: number;
  words?: string[];
  arbitraryCodeUnits?: boolean;
};
import { bits, numberTerm, wordDefinition } from "./numbers.ts";
const definitions = [
  "(set-logic QF_FPBV)",
  "(define-fun finite ((x Float64)) Bool (and (not (fp.isNaN x)) (not (fp.isInfinite x))))",
  "(define-fun integer ((x Float64)) Bool (and (finite x) (fp.eq x (fp.roundToIntegral RTZ x))))",
  "(define-fun safe ((x Float64)) Bool (and (integer x) (fp.leq (fp.abs x) " +
    bits(Number.MAX_SAFE_INTEGER) +
    ")))",
  "(define-fun index53 ((x Float64)) Bool (and (safe x) (fp.geq x " + bits(0) + ")))",
  "(define-fun u32 ((x Float64)) Bool (and (index53 x) (fp.leq x " + bits(0xffffffff) + ")))",
  // fp.min and fp.max have an underspecified zero tie. JS requires a particular sign.
  ...(["min", "max"] as const).map((k) => {
    const cmp = k === "min" ? "fp.lt" : "fp.gt",
      sign = k === "min" ? "fp.isNegative" : "fp.isPositive";
    return (
      "(define-fun js" +
      k +
      " ((x Float64) (y Float64)) Float64 " +
      "(ite (fp.isNaN x) x (ite (fp.isNaN y) y (ite (or (" +
      cmp +
      " x y) (and (fp.eq x y) (" +
      sign +
      " x))) x y))))"
    );
  }),
];
const call = (op: string, ...params: string[]) => "(" + op + " " + params.join(" ") + ")";
export function queries(d: Definition, compact: "exact" | "witness" | "none" = "none"): Query[] {
  return renderQueries(d, compact, false);
}
// Over-approximate each charCodeAt read by a fresh, unconstrained binary64
// value. A real counterexample always remains a counterexample after this
// relaxation. Only use UNSAT on a violation, never SAT on any query.
export function relaxCodeUnits(d: Definition, index: number) {
  const q = renderQueries(d, "none", true)[index];
  if (q.expect !== "unsat") throw Error("Cannot relax an input-domain check");
  return { ...q, arbitraryCodeUnits: true };
}
function renderQueries(d: Definition, compact: "exact" | "witness" | "none", relax: boolean): Query[] {
  const plan = compact === "none" ? undefined : lengthPlan(d);
  const byLength = !!plan && (!plan.witnessOnly || compact === "witness");
  const dict = byLength && plan?.words ? dictionary(plan.words) : undefined;
  const width = indexWidth(d);
  const lines = [...definitions];
  let words = false,
    extended = d.params.some((p) => p.sort !== "number" && p.sort !== "boolean");
  [...d.params, ...(d.fields ?? [])].forEach((p, i) => {
    if (width) {
      // Every w-bit unsigned integer is represented exactly in binary64 for w <= 53.
      // Include -0 as an independent choice for the integer zero.
      lines.push(
        "(declare-const u" + i + " (_ BitVec " + width + "))",
        "(declare-const minus" + i + " Bool)",
        "(define-fun x" +
          i +
          " () Float64 (ite (and minus" +
          i +
          " (= u" +
          i +
          " (_ bv0 " +
          width +
          "))) " +
          bits(-0) +
          " ((_ to_fp_unsigned 11 53) RNE u" +
          i +
          ")))",
      );
    } else lines.push("(declare-const x" + i + " " + storage(p.sort) + ")");
    if (p.sort === "null" || p.sort === "undefined") lines.push("(assert " + is(p.sort, "x" + i) + ")");
    if (p.sort === "unknown") {
      if (p.kinds?.length) lines.push("(assert " + membership(p.kinds, "x" + i) + ")");
      lines.push("(assert (=> " + is("string", "x" + i) + " (validLength (getStr x" + i + "))))");
    }
    if (p.sort === "string") lines.push("(assert (validLength x" + i + "))");
  });
  const cache = new Map<Expr, string>();
  const allocated = new Set<number>();
  // Compare exact lengths in their native integer representation. The domain
  // excludes oversized input strings and creation checks cover concatenations.
  function exactLength(e: Expr, fuel = 64): string | undefined {
    if (fuel <= 0) return;
    if (e.op === "result") return exactLength(d.body, fuel - 1);
    if (e.op === "length")
      return dict
        ? dict.length(render(e.args[0]))
        : byLength
          ? render(e.args[0])
          : "(seq.len " + render(e.args[0]) + ")";
    if (e.op === "literal" && Number.isSafeInteger(e.value) && e.value! >= 0) return String(e.value);
    if (e.op === "if" && e.sort === "number") {
      const a = exactLength(e.args[1], fuel - 1),
        b = exactLength(e.args[2], fuel - 1);
      if (a && b) return call("ite", render(e.args[0]), a, b);
    }
  }
  function render(e: Expr): string {
    if (e.op === "literal") return bits(e.value!);
    if (e.op === "arg") return "x" + e.value;
    if (e.op === "true" || e.op === "false" || e.op === "result") return e.op;
    const old = cache.get(e);
    if (old) return old;
    const [a, b, c] = e.args.map(render);
    let value: string;
    if (e.sort !== "number" && e.sort !== "boolean") extended = true;
    const exact =
      extended && e.args[0]?.sort === "number" && ["<", ">", "<=", ">=", "==="].includes(e.op)
        ? e.args.map((x) => exactLength(x))
        : undefined;
    if (exact && exact[0] && exact[1]) value = call(e.op === "===" ? "=" : e.op, exact[0], exact[1]);
    else if (
      e.args[0]?.sort === "bigint" &&
      ["neg", "+", "-", "*", "/", "%", "<", ">", "<=", ">="].includes(e.op)
    )
      value = bigTerm(e, a, b);
    else
      switch (e.op) {
        case "if":
          value = call("ite", a, b, c);
          break;
        case "min":
        case "max":
          value = call("js" + e.op, a, b);
          break;
        case "abs":
        case "neg":
          value = call("fp." + e.op, a);
          break;
        case "trunc":
        case "floor":
        case "ceil":
          value = call("fp.roundToIntegral", { trunc: "RTZ", floor: "RTN", ceil: "RTP" }[e.op], a);
          break;
        case "+":
        case "-":
        case "*":
        case "/":
          value = call("fp." + { "+": "add", "-": "sub", "*": "mul", "/": "div" }[e.op], "RNE", a, b);
          break;
        case "<":
        case "<=":
        case ">":
        case ">=":
          value = call("fp." + { "<": "lt", "<=": "leq", ">": "gt", ">=": "geq" }[e.op], a, b);
          break;
        case "===":
        case "!==": {
          const eq = equalTerm(e.args[0].sort, a, b, false);
          value = e.op === "===" ? eq : call("not", eq);
          break;
        }
        // Logical equality of SMT floats distinguishes zeros and equates NaNs.
        case "is":
          value = call("=", a, b);
          break;
        case "&&":
        case "||":
          value = call(e.op === "&&" ? "and" : "or", a, b);
          break;
        case "!":
          value = call("not", a);
          break;
        case "isNumber":
          value = e.args[0].sort === "unknown" ? is("number", a) : String(e.args[0].sort === "number");
          break;
        case "isInteger":
        case "isSafeInteger":
        case "isFinite":
        case "isNaN": {
          const check = {
            isInteger: "integer",
            isSafeInteger: "safe",
            isFinite: "finite",
            isNaN: "fp.isNaN",
          }[e.op];
          value =
            e.args[0].sort === "number"
              ? call(check, a)
              : e.args[0].sort === "unknown"
                ? call("and", is("number", a), call(check, "(getNum " + a + ")"))
                : "false";
          break;
        }
        case "u32":
        case "index53":
          value =
            width && e.args[0].op === "arg" && (e.op === "index53" || width === 32) ? "true" : call(e.op, a);
          break;
        case "newArray":
        case "newRecord": {
          value = "(" + (e.op === "newArray" ? "VArr" : "VObj") + " (- " + e.value + "))";
          if (!allocated.has(e.value!)) {
            allocated.add(e.value!);
            e.args.forEach((v, i) =>
              lines.push("(define-fun " + slot(e, i) + " () " + storage(v.sort) + " " + render(v) + ")"),
            );
          }
          break;
        }
        case "box":
        case "unbox":
        case "tag":
        case "typeOf":
        case "string":
        case "bigint":
        case "null":
        case "undefined":
        case "length":
        case "truthy":
        case "concat":
        case "startsWith":
        case "endsWith":
        case "includes":
        case "slice":
        case "charAt":
        case "relativeAt":
        case "charCodeAt":
        case "sliceRange":
        case "validLength":
          value = valueTerm(e, a, b, byLength, dict);
          break;
        default:
          value = numberTerm(e.op, a, b, () => {
            words = true;
          });
      }
    const key = "v" + cache.size;
    if (relax && e.op === "charCodeAt") lines.push("(declare-const " + key + " Float64)");
    else lines.push("(define-fun " + key + " () " + storage(e.sort) + " " + value + ")");
    cache.set(e, key);
    return key;
  }
  const body = render(d.body),
    ok = render(d.returns),
    bound = d.bounded ? render(d.bounded) : "true";
  lines.push("(define-fun result () " + storage(d.body.sort) + " " + body + ")");
  const pres = [...(d.assumptions ?? []).map(render), ...d.requires.map((x) => render(x.expr))];
  const posts = d.ensures.map((x) => render(x.expr));
  const accesses = (d.accesses ?? []).map((g) => ({ ...g, term: render(g.expr) }));
  for (const p of d.projections ?? []) {
    const x = render(p.index);
    lines.push("(define-fun readIndex" + p.field + " () Float64 " + x + ")");
  }
  if (allocated.size) {
    // Reserve negative object and array IDs for fresh references exclusively.
    [...d.params, ...(d.fields ?? [])].forEach((p, i) => {
      if (p.sort !== "unknown") return;
      for (const [k, get] of [
        ["object", "getObj"],
        ["array", "getArr"],
      ] as const) {
        lines.push("(assert (=> " + is(k, "x" + i) + " (>= (" + get + " x" + i + ") 0)))");
      }
    });
  }
  if (extended)
    lines.splice(
      0,
      1,
      "(set-logic ALL)",
      ...(dict?.definitions.length
        ? [...lengthDefinitions.slice(0, 2), ...dict.definitions]
        : byLength
          ? lengthDefinitions
          : extendedDefinitions),
    );
  if (words) lines.splice(1, 0, wordDefinition);
  const make = (
    kind: Query["kind"],
    line: number,
    label: string,
    violation?: string,
    before?: number,
  ): Query => ({
    kind,
    line,
    label,
    expect: violation ? "unsat" : "sat",
    ...(byLength ? { stringUnit: plan!.unit, words: plan!.words } : {}),
    smt: [
      ...lines,
      ...pres
        .slice(0, before === undefined ? pres.length : (d.assumptions?.length ?? 0) + before)
        .map((x) => "(assert " + x + ")"),
      ...(violation ? ["(assert (not " + violation + "))"] : []),
      "(check-sat)",
      "",
    ].join("\n"),
  });
  return [
    make("domain", d.line, "nonempty preconditions"),
    ...accesses
      .filter((g) => g.before !== undefined)
      .map((g) => make("access", g.line, g.label, g.term, g.before)),
    ...(bound === "true"
      ? []
      : [make("bound", d.line, "loop completes in " + d.unroll + " iteration(s)", bound)]),
    ...(ok === "true" ? [] : [make("returns", d.line, "normal return", ok)]),
    ...accesses.filter((g) => g.before === undefined).map((g) => make("access", g.line, g.label, g.term)),
    ...posts.map((p, i) => make("ensures", d.ensures[i].line, d.ensures[i].label, p)),
  ];
}
