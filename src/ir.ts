// Solver symbols are generated from indices. No user text becomes proof code.
export type Sort = "number" | "boolean" | "unknown";
export type Op =
  | "literal"
  | "arg"
  | "result"
  | "true"
  | "false"
  | "if"
  | "+"
  | "-"
  | "*"
  | "/"
  | "neg"
  | "!"
  | "&&"
  | "||"
  | "==="
  | "!=="
  | "<"
  | ">"
  | "<="
  | ">="
  | "min"
  | "max"
  | "abs"
  | "trunc"
  | "floor"
  | "ceil"
  | "isFinite"
  | "isNaN"
  | "isInteger"
  | "isSafeInteger"
  | "isNumber"
  | "is"
  | "u32"
  | "index53";
export type Expr = { op: Op; sort: Sort; args: Expr[]; value?: number };
export type Clause = { label: string; line: number; expr: Expr };
export type Definition = {
  file: string;
  line: number;
  name: string;
  params: { name: string; sort: Sort }[];
  requires: Clause[];
  ensures: Clause[];
  body: Expr;
  returns: Expr;
  constants: { name: string; file: string; value: number; sha256: string }[];
  sha256: string;
};
export const expr = (op: Op, sort: Sort, ...args: Expr[]): Expr => ({ op, sort, args });
export const lit = (value: number): Expr => ({ ...expr("literal", "number"), value });
export const truth = (x: boolean): Expr => expr(x ? "true" : "false", "boolean");
export function requireThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export function expect(e: Expr, s: Sort) {
  requireThat(e.sort === s, "Expected " + s + ", got " + e.sort + " in " + e.op);
  return e;
}
export function choose(c: Expr, a: Expr, b: Expr): Expr {
  expect(c, "boolean");
  requireThat(a.sort === b.sort, "Mixed branch types");
  if (a === b || (a.op === b.op && ["true", "false"].includes(a.op))) return a;
  return expr("if", a.sort, c, a, b);
}
export function terms(e: Expr): Expr[] {
  return e.op === "&&" ? e.args.flatMap(terms) : [e];
}
export function indexWidth(d: Definition): 32 | 53 | undefined {
  const guards = d.requires.flatMap((c) => terms(c.expr));
  const exact = (op: Op) =>
    d.params.length > 0 &&
    d.params.every(
      (p, i) =>
        p.sort === "number" &&
        guards.some((g) => g.op === op && g.args[0].op === "arg" && g.args[0].value === i),
    );
  return exact("u32") ? 32 : exact("index53") ? 53 : undefined;
}
