import { choose, expect, expr, lit, possible, requireThat, truth, type Expr } from "./ir.ts";
import { arithmetic, equality, missing, restrict, stringValue, tag, truthy } from "./values.ts";

// No ToPrimitive hooks, locale-dependent conversion or decimal printer
// axioms. Numeric conversions here are either literals or identities.
export function textOf(v: Expr): Expr {
  switch (v.sort) {
    case "string":
      return v;
    case "boolean":
      return choose(v, stringValue("true"), stringValue("false"));
    case "null":
    case "undefined":
      return stringValue(v.sort);
    case "number":
      if (v.op === "literal") return stringValue(String(v.value));
      break;
    case "bigint":
      if (v.op === "bigint") return stringValue(v.text!);
      break;
    case "unknown": {
      const tags = possible(v);
      requireThat(
        tags.length && tags.every((k) => ["string", "boolean", "null", "undefined"].includes(k)),
        "Unmodeled string conversion",
      );
      const first = tags[0];
      const x = textOf(restrict(v, [first]));
      return tags.slice(1).reduce((other, k) => choose(tag(v, [k]), textOf(restrict(v, [k])), other), x);
    }
  }
  throw Error("Unmodeled string conversion");
}
export function converted(name: string, args: Expr[]) {
  requireThat(args.length <= 1, "Expected at most one primitive conversion argument");
  const x = args[0];
  if (name === "Boolean") return x ? truthy(x) : truth(false);
  if (name === "String") return x ? textOf(x) : stringValue("");
  if (!x || x.sort === "null") return lit(0);
  if (x.sort === "undefined") return lit(NaN);
  if (x.sort === "boolean") return choose(x, lit(1), lit(0));
  if (x.op === "string" || x.op === "bigint") return lit(Number(x.text!));
  return expect(x, "number");
}
export function joinText(parts: Expr[], protect: (e: Expr) => void) {
  return parts.reduce((a, b) => {
    if (a.op === "string" && a.text === "") return b;
    if (b.op === "string" && b.text === "") return a;
    return arithmetic("+", a, b, protect);
  });
}

// JS bracket access requires a canonical, integral property name. Methods
// instead truncate a number toward zero and convert NaN to zero. Out-of-
// range results differ for [], .at(), .charAt() and .charCodeAt().
export function unit(s: Expr, op: "bracket" | "at" | "charAt" | "charCodeAt", i: Expr = lit(0)) {
  expect(s, "string");
  const bracket = op === "bracket",
    code = op === "charCodeAt";
  if (!bracket && i.sort === "undefined") i = lit(0);
  if (bracket && i.op === "string" && /^(0|[1-9][0-9]*)$/.test(i.text!)) i = lit(Number(i.text!));
  expect(i, "number");
  const absent = code ? lit(NaN) : op === "charAt" ? stringValue("") : missing();
  const name = code ? "charCodeAt" : "charAt";
  let ch: Expr;
  if (i.op === "literal") {
    const n = bracket ? i.value! : Math.trunc(i.value! || 0);
    if (!Number.isSafeInteger(n) || (n < 0 && op !== "at")) return absent;
    ch =
      n < 0
        ? { ...expr("relativeAt", "string", s), value: -n }
        : { ...expr(name, code ? "number" : "string", s), value: n };
  } else {
    const index = bracket ? i : choose(expr("isNaN", "boolean", i), lit(0), expr("trunc", "number", i));
    ch = expr(op === "at" ? "relativeAt" : name, code ? "number" : "string", s, index);
  }
  if (code || op === "charAt") return ch;
  return choose(equality("===", ch, stringValue("")), missing(), ch);
}
function argument(v: Expr) {
  requireThat(v.op === "literal", "Expected a literal string position");
  const n = Math.trunc(v.value! || 0);
  return Math.max(-Number.MAX_SAFE_INTEGER, Math.min(n, Number.MAX_SAFE_INTEGER));
}
export function segment(s: Expr, method: "slice" | "substring", args: Expr[]) {
  requireThat(args.length <= 2, "Expected at most two positions");
  let start = args[0] && args[0].sort !== "undefined" ? argument(args[0]) : 0;
  let end = args[1] && args[1].sort !== "undefined" ? argument(args[1]) : undefined;
  if (method === "substring") {
    start = Math.max(0, start);
    if (end !== undefined) {
      end = Math.max(0, end);
      if (start > end) [start, end] = [end, start];
    }
  }
  if (start < 0 || (end !== undefined && end < 0))
    return {
      ...expr("sliceRange", "string", s),
      value: start,
      text: end === undefined ? undefined : String(end),
    };
  return {
    ...expr("slice", "string", s),
    value: start,
    text: end === undefined ? undefined : String(Math.max(0, end - start)),
  };
}
