import ts from "ts-parser";
import { box, possible, requireThat, type Expr, type Parameter } from "./ir.ts";
import { missing, tag } from "./values.ts";

// Only immutable, top-level, single-binding declarations with one unambiguous
// source binding. The caller checks for shadowing and for cycles.
type Binding = { statement: ts.VariableStatement; decl: ts.VariableDeclaration; value: ts.Expression };
const byFile = new WeakMap<ts.SourceFile, Map<string, Binding>>();
export function fileConst(sf: ts.SourceFile, name: string) {
  let table = byFile.get(sf);
  if (!table) {
    table = new Map();
    byFile.set(sf, table);
    for (const statement of sf.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      const { declarations, flags } = statement.declarationList;
      if (!(flags & ts.NodeFlags.Const) || flags & ts.NodeFlags.Using || declarations.length !== 1) continue;
      const decl = declarations[0];
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      table.set(decl.name.text, { statement, decl, value: decl.initializer });
    }
  }
  return table.get(name);
}
type Helper = { params: Parameter[]; body: Expr; assumptions: Expr[]; returns: Expr; bounded: Expr };
export function inline(fn: Helper, args: Expr[], protect: (x: Expr) => void) {
  const values = fn.params.map((p, i) => {
    const a = args[i] ?? missing();
    if (p.sort === "unknown") {
      if (p.kinds && !possible(a).every((k) => p.kinds!.includes(k))) protect(tag(a, p.kinds));
      return box(a);
    }
    requireThat(p.sort === a.sort, "Helper argument type is not established for " + p.name);
    return a;
  });
  const memo = new Map<Expr, Expr>();
  function sub(e: Expr): Expr {
    if (e.op === "arg") {
      const val = values[e.value!];
      requireThat(val, "Missing helper argument");
      return val;
    }
    const old = memo.get(e);
    if (old) return old;
    requireThat(memo.size < 8192, "Helper expansion limit exceeded");
    const copy = { ...e, args: e.args.map(sub) };
    memo.set(e, copy);
    return copy;
  }
  for (const a of [...fn.assumptions, fn.returns, fn.bounded]) if (a.op !== "true") protect(sub(a));
  return sub(fn.body);
}
