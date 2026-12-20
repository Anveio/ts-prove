// Solver symbols are generated from indices. No user text becomes proof code.
export type Primitive = "number" | "boolean" | "string" | "bigint" | "null" | "undefined";
export type Kind = Primitive | "object" | "array" | "function" | "symbol";
export const kinds: Kind[] = [
  "number",
  "boolean",
  "string",
  "bigint",
  "null",
  "undefined",
  "object",
  "array",
  "function",
  "symbol",
];
export type Sort = Primitive | "unknown";
export type Parameter = { name: string; sort: Sort; kinds?: Kind[] };
export type Op =
  | "newArray"
  | "newRecord"
  | "string"
  | "bigint"
  | "null"
  | "undefined"
  | "tag"
  | "typeOf"
  | "truthy"
  | "box"
  | "unbox"
  | "length"
  | "concat"
  | "startsWith"
  | "endsWith"
  | "includes"
  | "relativeAt"
  | "sliceRange"
  | "charCodeAt"
  | "charAt"
  | "slice"
  | "validLength"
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
  | "%"
  | "~"
  | "&"
  | "|"
  | "^"
  | "<<"
  | ">>"
  | ">>>"
  | "imul"
  | "round"
  | "sign"
  | "fround"
  | "clz32"
  | "neg"
  | "!"
  | "&&"
  | "||"
  | "==="
  | "=="
  | "!="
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
export type Expr = {
  keys?: string[];
  op: Op;
  sort: Sort;
  args: Expr[];
  value?: number;
  text?: string;
  kinds?: Kind[];
};
export type Clause = { label: string; line: number; expr: Expr };
export type Definition = {
  file: string;
  line: number;
  name: string;
  params: Parameter[];
  fields?: Parameter[];
  projections?: { field: number; index: Expr }[];
  accesses?: (Clause & { before?: number })[];
  assumptions?: Expr[];
  requires: Clause[];
  ensures: Clause[];
  body: Expr;
  returns: Expr;
  bounded?: Expr;
  unroll?: number;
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
  if (a.sort !== b.sort) {
    a = box(a);
    b = box(b);
  }
  if (a === b || (a.op === b.op && ["true", "false"].includes(a.op))) return a;
  const result = expr("if", a.sort, c, a, b);
  if (result.sort === "unknown") result.kinds = [...new Set([...possible(a), ...possible(b)])];
  return result;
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

export const possible = (e: Expr): Kind[] => (e.sort === "unknown" ? (e.kinds ?? kinds) : [e.sort]);
export function box(e: Expr): Expr {
  return e.sort === "unknown" ? e : { ...expr("box", "unknown", e), kinds: [e.sort] };
}
