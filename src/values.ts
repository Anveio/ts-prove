import {
  box,
  choose,
  expr,
  kinds,
  lit,
  possible,
  requireThat,
  truth,
  type Expr,
  type Kind,
  type Sort,
  type Op,
} from "./ir.ts";
export type Env = Map<string, Expr>;
export const stringValue = (text: string): Expr => ({ ...expr("string", "string"), text });
export const integer = (v: bigint): Expr => ({ ...expr("bigint", "bigint"), text: String(v) });
export const missing = () => expr("undefined", "undefined");
export const nullValue = () => expr("null", "null");
export const not = (x: Expr): Expr =>
  x.op === "true"
    ? truth(false)
    : x.op === "false"
      ? truth(true)
      : x.op === "!"
        ? x.args[0]
        : expr("!", "boolean", x);
export const and = (x: Expr, y: Expr): Expr =>
  x.op === "true"
    ? y
    : y.op === "true"
      ? x
      : x.op === "false" || y.op === "false"
        ? truth(false)
        : expr("&&", "boolean", x, y);
export function truthy(e: Expr): Expr {
  if (e.sort === "boolean") return e;
  if (e.sort === "undefined" || e.sort === "null") return truth(false);
  return expr("truthy", "boolean", e);
}
export function tag(e: Expr, accept: Kind[]): Expr {
  if (e.sort !== "unknown") return truth(accept.includes(e.sort));
  return { ...expr("tag", "boolean", e), kinds: accept };
}
export const nullish = (e: Expr) => tag(e, ["null", "undefined"]);
const types = (s: string) => kinds.filter((k) => (k === "null" || k === "array" ? "object" : k) === s);
export function equality(op: Op, a: Expr, b: Expr): Expr {
  if (op === "!==" || op === "!=") return not(equality(op === "!==" ? "===" : ("==" as Op), a, b));
  if (op === "==") {
    requireThat(
      [a, b].some((x) => x.op === "null" || x.op === "undefined"),
      "Only nullish loose equality is supported",
    );
    return nullish(a.op === "null" || a.op === "undefined" ? b : a);
  }
  if (a.op === "typeOf" && b.op === "string") return tag(a.args[0], types(b.text!));
  if (b.op === "typeOf" && a.op === "string") return tag(b.args[0], types(a.text!));
  if (a.sort === "null" || a.sort === "undefined") return tag(b, [a.sort]);
  if (b.sort === "null" || b.sort === "undefined") return tag(a, [b.sort]);
  if (a.sort === "unknown" || b.sort === "unknown") return expr(op, "boolean", box(a), box(b));
  if (a.sort !== b.sort) return truth(false);
  return expr(op, "boolean", a, b);
}
// Refinement only happens under an already tested branch. An assertion such
// as x as number is erased and never creates an unbox operation.
export function restrict(e: Expr, allowed: Kind[]): Expr {
  if (e.sort !== "unknown") return e;
  const ks = possible(e).filter((k) => allowed.includes(k));
  if (ks.length === 1 && ["number", "boolean", "bigint", "string", "null", "undefined"].includes(ks[0]))
    return expr("unbox", ks[0] as Sort, e);
  return { ...e, kinds: ks };
}
export function refine(env: Env, c: Expr, t: boolean): Env {
  if (c.op === "!") return refine(env, c.args[0], !t);
  if ((c.op === "&&" && t) || (c.op === "||" && !t)) return refine(refine(env, c.args[0], t), c.args[1], t);
  let ks: Kind[] | undefined;
  if (c.op === "tag") ks = c.kinds;
  else if (["isInteger", "isFinite", "isSafeInteger", "isNaN"].includes(c.op) && t) ks = ["number"];
  else if (c.op === "truthy" && t) ks = kinds.filter((k) => !["null", "undefined"].includes(k));
  if (!ks) return env;
  const target = c.args[0],
    out = new Map(env);
  for (const [name, val] of env)
    if (val === target || (target.op === "arg" && val.op === "arg" && val.value === target.value))
      out.set(name, restrict(val, t ? ks : kinds.filter((k) => !ks.includes(k))));
  return out;
}
export function coalesce(a: Expr, b: Expr): Expr {
  if (a.op === "if" && a.sort === "unknown") {
    const [c, x, y] = a.args;
    if (x.op === "box" && y.op === "box") {
      const first = x.args[0],
        second = y.args[0];
      return choose(c, coalesce(first, b), coalesce(second, b));
    }
  }
  if (a.sort === "null" || a.sort === "undefined") return b;
  if (a.sort !== "unknown") return a;
  const left = restrict(
    a,
    kinds.filter((k) => k !== "null" && k !== "undefined"),
  );
  return choose(nullish(a), b, left);
}
export function arithmetic(op: Op, a: Expr, b: Expr, obligation: (goal: Expr) => void): Expr {
  const cmp = ["<", "<=", ">", ">="].includes(op);
  if (a.sort === "string" && b.sort === "string" && op === "+") {
    const value = expr("concat", "string", a, b);
    obligation(expr("validLength", "boolean", value));
    return value;
  }
  requireThat(
    a.sort === b.sort && (a.sort === "number" || a.sort === "bigint"),
    "Expected like numeric operands for " + op,
  );
  if (a.sort === "bigint") {
    requireThat(cmp || ["+", "-", "*", "/", "%"].includes(op), "Unsupported BigInt operation " + op);
    if (op === "/" || op === "%") {
      if (b.op === "bigint" && b.text !== "0") {
      } else obligation(not(equality("===", b, integer(0n))));
    }
  }
  return expr(op, cmp ? "boolean" : a.sort, a, b);
}
export const isIndex = (x: Expr) => x.op === "literal" && Number.isSafeInteger(x.value) && x.value! >= 0;
