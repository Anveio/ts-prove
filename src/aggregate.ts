import ts from "ts-parser";
import { choose, expr, lit, requireThat, type Expr } from "./ir.ts";
import { equality, isIndex, missing } from "./values.ts";

export const fresh = (v: Expr) => v.op === "newRecord" || v.op === "newArray";
export function structured(v: Expr): boolean {
  return fresh(v) || (v.op === "if" && structured(v.args[1]) && structured(v.args[2]));
}
// Use a fresh reference for each construction, including two executions of
// the same source node in an unrolled loop or two calls to the same helper.
export function construct(
  x: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression,
  read: (e: ts.Expression) => Expr,
  id: number,
) {
  const array = ts.isArrayLiteralExpression(x);
  const entries = new Map<string, Expr>();
  if (ts.isArrayLiteralExpression(x)) {
    for (const m of x.elements) {
      if (ts.isSpreadElement(m)) {
        const a = read(m.expression);
        requireThat(a.op === "newArray", "Only fresh dense array spreads are supported");
        for (const item of a.args) entries.set(String(entries.size), item);
      } else {
        requireThat(!ts.isOmittedExpression(m), "Sparse array literal");
        entries.set(String(entries.size), read(m));
      }
    }
  } else
    for (const member of x.properties) {
      if (ts.isSpreadAssignment(member)) {
        const a = read(member.expression);
        requireThat(a.op === "newRecord", "Only fresh record spreads are supported");
        a.keys!.forEach((key, i) => entries.set(key, a.args[i]));
        continue;
      }
      requireThat(
        ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member),
        "A fresh record needs ordinary data members",
      );
      requireThat(
        ts.isIdentifier(member.name) || ts.isStringLiteral(member.name),
        "Dynamic record keys are unsupported",
      );
      const key = member.name.text;
      requireThat(/^[a-zA-Z_$][\w$]*$/.test(key) && key !== "__proto__", "Unsafe or unsupported record key");
      if (ts.isShorthandPropertyAssignment(member)) {
        requireThat(!member.objectAssignmentInitializer, "Unexpected shorthand initializer");
        entries.set(key, read(member.name));
      } else entries.set(key, read(member.initializer));
    }
  requireThat(entries.size <= 128 && id <= 256, "Aggregate expansion limit reached");
  return {
    ...expr(array ? "newArray" : "newRecord", "unknown", ...entries.values()),
    keys: [...entries.keys()],
    kinds: [array ? "array" : "object"] as ("array" | "object")[],
    value: id,
  };
}
export function member(v: Expr, key: string): Expr {
  if (v.op === "if") return choose(v.args[0], member(v.args[1], key), member(v.args[2], key));
  requireThat(fresh(v), "Expected a fresh aggregate");
  if (v.op === "newArray" && key === "length") return lit(v.args.length);
  const index = v.keys!.indexOf(key);
  if (index < 0 && v.op === "newArray" && /^(0|[1-9][0-9]*)$/.test(key)) return missing();
  requireThat(index >= 0, "Not an own data member " + key);
  return v.args[index];
}
export function at(v: Expr, key: Expr): Expr {
  if (isIndex(key)) return member(v, String(key.value));
  requireThat(key.sort === "number", "Expected a numeric element index");
  if (v.op === "if") return choose(v.args[0], at(v.args[1], key), at(v.args[2], key));
  requireThat(v.op === "newArray", "Dynamic keys require an array");
  // Ordinary, newly allocated arrays have no other numeric properties.
  let result = missing();
  for (let i = v.args.length - 1; i >= 0; i--)
    result = choose(equality("===", key, lit(i)), v.args[i], result);
  return result;
}
export function allocations(root: Expr) {
  const found = new Map<number, Expr>();
  const seen = new Set<Expr>();
  function visit(x: Expr) {
    if (seen.has(x)) return;
    seen.add(x);
    if (fresh(x)) found.set(x.value!, x);
    for (const v of x.args) visit(v);
  }
  visit(root);
  return found;
}
export const slot = (v: Expr, i: number) => "member" + v.value + "_" + i;
