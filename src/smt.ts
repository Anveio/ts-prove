import { indexWidth, type Definition, type Expr } from "./ir.ts";

export type Query = {
  kind: "domain" | "returns" | "ensures";
  line: number;
  label: string;
  expect: "sat" | "unsat";
  smt: string;
};
const bits = (x: number) => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  return "((_ to_fp 11 53) #x" + view.getBigUint64(0).toString(16).padStart(16, "0") + ")";
};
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
const num = (e: Expr) =>
  e.sort === "unknown" ? "numeric" + e.value : e.sort === "number" ? "true" : "false";
export function queries(d: Definition): Query[] {
  const width = indexWidth(d);
  const lines = [...definitions];
  d.params.forEach((p, i) => {
    if (p.sort === "unknown") lines.push("(declare-const numeric" + i + " Bool)");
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
    } else lines.push("(declare-const x" + i + " " + (p.sort === "boolean" ? "Bool" : "Float64") + ")");
  });
  const cache = new Map<Expr, string>();
  function render(e: Expr): string {
    if (e.op === "literal") return bits(e.value!);
    if (e.op === "arg") return "x" + e.value;
    if (e.op === "true" || e.op === "false" || e.op === "result") return e.op;
    const old = cache.get(e);
    if (old) return old;
    const [a, b, c] = e.args.map(render);
    let value: string;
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
        const eq = call(e.args[0].sort === "number" ? "fp.eq" : "=", a, b);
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
        value = num(e.args[0]);
        break;
      case "isInteger":
      case "isSafeInteger":
      case "isFinite":
      case "isNaN": {
        const check = { isInteger: "integer", isSafeInteger: "safe", isFinite: "finite", isNaN: "fp.isNaN" }[
          e.op
        ];
        value = e.args[0].sort === "boolean" ? "false" : call("and", num(e.args[0]), call(check, a));
        break;
      }
      case "u32":
      case "index53":
        value =
          width && e.args[0].op === "arg" && (e.op === "index53" || width === 32) ? "true" : call(e.op, a);
        break;
      default:
        throw Error("Unexpected IR operation");
    }
    const key = "v" + cache.size;
    lines.push(
      "(define-fun " + key + " () " + (e.sort === "boolean" ? "Bool" : "Float64") + " " + value + ")",
    );
    cache.set(e, key);
    return key;
  }
  const body = render(d.body),
    ok = render(d.returns);
  lines.push("(define-fun result () " + (d.body.sort === "boolean" ? "Bool" : "Float64") + " " + body + ")");
  const pres = d.requires.map((x) => render(x.expr));
  const posts = d.ensures.map((x) => render(x.expr));
  for (const x of pres) lines.push("(assert " + x + ")");
  const make = (kind: Query["kind"], line: number, label: string, violation?: string): Query => ({
    kind,
    line,
    label,
    expect: violation ? "unsat" : "sat",
    smt: [...lines, ...(violation ? ["(assert (not " + violation + "))"] : []), "(check-sat)", ""].join("\n"),
  });
  return [
    make("domain", d.line, "nonempty preconditions"),
    ...(ok === "true" ? [] : [make("returns", d.line, "normal return", ok)]),
    ...posts.map((p, i) => make("ensures", d.ensures[i].line, d.ensures[i].label, p)),
  ];
}

export function withValues(d: Definition, q: Query) {
  const parts = q.smt.split("(check-sat)");
  const fields: string[] = [];
  const hex = (s: string) => "(ite (fp.isNaN " + s + ") #x7ff8000000000000 (fp.to_ieee_bv " + s + "))";
  const add = (term: string, sort: string) => {
    const key = "out" + fields.length;
    parts[0] +=
      "(define-fun " +
      key +
      " () " +
      (sort === "boolean" ? "Bool" : "(_ BitVec 64)") +
      " " +
      (sort === "boolean" ? term : hex(term)) +
      ")\n";
    fields.push(key);
  };
  d.params.forEach((p, i) => {
    add("x" + i, p.sort);
    if (p.sort === "unknown") add("numeric" + i, "boolean");
  });
  add("result", d.body.sort);
  return parts[0] + "(check-sat)\n(get-value (" + fields.join(" ") + "))\n";
}
