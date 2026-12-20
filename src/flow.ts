import ts from "ts-parser";
import { bindPattern, type DataInputs } from "./data.ts";
import { choose, expr, lit, requireThat, truth, type Expr, type Op } from "./ir.ts";
import { arithmetic, equality, integer, missing, not, refine, truthy, type Env } from "./values.ts";
import { numberOps } from "./numbers.ts";

type Flow = { value?: Expr; ok: Expr; bounded: Expr };
type Next = (env: Env) => Flow;
type Transfers = { leave?: Next; again?: Next };
type Context = {
  ident: (x: ts.Node) => string;
  validLocal: (name: string) => boolean;
  read: (x: ts.Expression, env: Env) => Expr;
  under: <T>(guard: Expr, readIt: () => T) => T;
  protect: (goal: Expr) => void;
  limit: number;
  data: DataInputs;
  access: (x: Expr) => void;
};
const K = ts.SyntaxKind;
const finished = (value: Expr): Flow => ({ value, ok: truth(true), bounded: truth(true) });
const stop = (bound: boolean): Flow => ({ ok: truth(bound), bounded: truth(!bound) });
// Falling off the end of a synchronous JS function returns undefined.
const implicit = (): Flow => finished(missing());

// Persistent environments retain the value of every input at entry for the
// specification. The continuation for a block drops bindings created inside it.
export function execute(body: ts.ConciseBody, initial: Env, ctx: Context): Flow {
  const { ident, read, under, protect, limit } = ctx;
  requireThat(Number.isInteger(limit) && limit >= 0 && limit <= 32, "Unroll limit must be 0 through 32");
  if (!ts.isBlock(body)) return finished(read(body, initial));
  const outer = body;
  const mutable = new Set(initial.keys());
  let budget = 4096;
  function restore(e: Env, parent: Env) {
    const out = new Map<string, Expr>();
    for (const name of parent.keys()) out.set(name, e.get(name)!);
    return out;
  }
  function branch(c: Expr, e: Env, yes: Next, no: Next): Flow {
    const a = under(c, () => yes(refine(e, c, true)));
    const b = under(not(c), () => no(refine(e, c, false)));
    return {
      ok: choose(c, a.ok, b.ok),
      bounded: choose(c, a.bounded, b.bounded),
      value: a.value && b.value ? choose(c, a.value, b.value) : (a.value ?? b.value),
    };
  }
  function declare(list: ts.VariableDeclarationList, e: Env): Env {
    requireThat(!(list.flags & ts.NodeFlags.Using), "Resource disposal is unsupported");
    requireThat(
      list.flags & ts.NodeFlags.BlockScoped || list.parent.parent === outer,
      "A var declaration must be in the outer function block",
    );
    const out = new Map(e);
    for (const d of list.declarations) {
      if (!ts.isIdentifier(d.name)) {
        requireThat(d.initializer, "Destructuring needs an initializer");
        const before = new Set(out.keys());
        bindPattern(d.name, read(d.initializer, out), out, ctx.data, ident, ctx.access);
        for (const key of out.keys())
          if (!before.has(key)) {
            requireThat(ctx.validLocal(key), "Invalid binding " + key);
            if (!(list.flags & ts.NodeFlags.Const)) mutable.add(key);
          }
        continue;
      }
      const name = ident(d.name);
      requireThat(
        d.initializer && !out.has(name) && ctx.validLocal(name),
        "Expected a fresh, initialized local",
      );
      out.set(name, read(d.initializer, out));
      if (!(list.flags & ts.NodeFlags.Const)) mutable.add(name);
    }
    return out;
  }
  function update(x: ts.Expression, env: Env): Env {
    if (ts.isParenthesizedExpression(x)) return update(x.expression, env);
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === K.CommaToken)
      return update(x.right, update(x.left, env));
    const binary = ts.isBinaryExpression(x);
    const step = ts.isPostfixUnaryExpression(x) || ts.isPrefixUnaryExpression(x);
    requireThat(
      binary || (step && (x.operator === K.MinusMinusToken || x.operator === K.PlusPlusToken)),
      "Unsupported statement ExpressionStatement",
    );
    const name = ident(binary ? x.left : x.operand);
    const a = env.get(name);
    requireThat(a && mutable.has(name), "Assignment requires a mutable local or parameter");
    const token = binary ? x.operatorToken.getText() : x.operator === K.MinusMinusToken ? "-=" : "+=";
    const b = binary ? read(x.right, env) : a.sort === "bigint" ? integer(1n) : lit(1);
    if (token === "=") return new Map(env).set(name, b);
    const op = token.slice(0, -1) as Op;
    requireThat(token.endsWith("=") && numberOps.has(op), "Unsupported assignment " + token);
    // Keep concrete induction variables concrete for constant-index reads.
    if (
      a.op === "literal" &&
      b.op === "literal" &&
      (op === "+" || op === "-") &&
      Number.isSafeInteger(a.value) &&
      Number.isSafeInteger(b.value)
    ) {
      const v = op === "+" ? a.value! + b.value! : a.value! - b.value!;
      if (Number.isSafeInteger(v)) return new Map(env).set(name, lit(v));
    }
    return new Map(env).set(name, arithmetic(op, a, b, protect));
  }
  function block(stmts: readonly ts.Statement[], env: Env, next: Next, t: Transfers): Flow {
    function at(index: number, e: Env): Flow {
      if (index === stmts.length) return next(restore(e, env));
      return run(stmts[index], e, (m) => at(index + 1, m), t);
    }
    return at(0, env);
  }
  function run(s: ts.Statement, e: Env, next: Next, t: Transfers): Flow {
    requireThat(--budget > 0, "Too many branch continuations");
    if (ts.isEmptyStatement(s)) return next(e);
    if (ts.isBlock(s)) return block(s.statements, e, next, t);
    if (ts.isReturnStatement(s)) return finished(s.expression ? read(s.expression, e) : missing());
    if (ts.isThrowStatement(s)) return stop(false);
    if (ts.isVariableStatement(s)) return next(declare(s.declarationList, e));
    if (ts.isExpressionStatement(s)) {
      if (ts.isStringLiteral(s.expression)) return next(e);
      return next(update(s.expression, e));
    }
    if (ts.isIfStatement(s)) {
      const cond = truthy(read(s.expression, e));
      const yes = (env: Env) => run(s.thenStatement, env, next, t);
      const no = (env: Env) => (s.elseStatement ? run(s.elseStatement, env, next, t) : next(env));
      return branch(cond, e, yes, no);
    }
    if (ts.isBreakStatement(s) || ts.isContinueStatement(s)) {
      const jump = ts.isBreakStatement(s) ? t.leave : t.again;
      requireThat(!s.label && jump, "Unexpected or labelled control transfer");
      return jump(e);
    }
    if (ts.isSwitchStatement(s)) {
      const key = read(s.expression, e);
      const cases = [...s.caseBlock.clauses];
      requireThat(
        cases.length <= 96 && cases.filter(ts.isDefaultClause).length <= 1,
        "Unsupported switch shape",
      );
      requireThat(
        cases.every((c) => c.statements.every((st) => !ts.isVariableStatement(st))),
        "Put switch-local declarations inside braces",
      );
      const leave = (env: Env) => next(restore(env, e));
      const enter = (start: number, env: Env): Flow =>
        start < 0
          ? leave(env)
          : block(
              cases.slice(start).flatMap((c) => [...c.statements]),
              env,
              leave,
              { ...t, leave },
            );
      // A default in the middle is selected only once all labels miss.
      function search(i: number, env: Env): Flow {
        const c = cases[i];
        if (!c) return enter(cases.findIndex(ts.isDefaultClause), env);
        if (ts.isDefaultClause(c)) return search(i + 1, env);
        const match = equality("===", key, read(c.expression, env));
        return branch(
          match,
          env,
          (a) => enter(i, a),
          (b) => search(i + 1, b),
        );
      }
      return search(0, e);
    }
    if (ts.isForOfStatement(s)) {
      const loop = s;
      const list = loop.initializer;
      requireThat(
        !loop.awaitModifier &&
          ts.isVariableDeclarationList(list) &&
          list.flags & ts.NodeFlags.BlockScoped &&
          !(list.flags & ts.NodeFlags.Using) &&
          list.declarations.length === 1,
        "Use one let or const binding to iterate over dense data",
      );
      const key = ident(list.declarations[0].name);
      requireThat(!e.has(key) && ctx.validLocal(key), "Invalid loop binding " + key);
      if (!(list.flags & ts.NodeFlags.Const)) mutable.add(key);
      const source = read(loop.expression, e);
      const { length, tuple } = ctx.data.length(source);
      const leave = (env: Env) => next(restore(env, e));
      function test(env: Env, count: number): Flow {
        if (tuple !== undefined && count === tuple) return leave(env);
        const index = lit(count);
        return branch(
          expr("<", "boolean", index, length),
          env,
          (active) => {
            if (count >= limit) return stop(true);
            const value = ctx.data.element(source, index, active, ctx.access);
            const iteration = new Map(active).set(key, value);
            const again = (m: Env) => test(restore(m, e), count + 1);
            return run(loop.statement, iteration, again, { again, leave });
          },
          leave,
        );
      }
      return test(e, 0);
    }
    if (ts.isWhileStatement(s) || ts.isDoStatement(s) || ts.isForStatement(s)) {
      const loop = s;
      const init = ts.isForStatement(loop) ? loop.initializer : undefined;
      const start = init ? (ts.isVariableDeclarationList(init) ? declare(init, e) : update(init, e)) : e;
      const condition = ts.isForStatement(loop) ? loop.condition : loop.expression;
      const increment = ts.isForStatement(loop) ? loop.incrementor : undefined;
      const leave = (env: Env) => next(restore(env, e));
      function test(env: Env, count: number): Flow {
        const cond = condition ? truthy(read(condition, env)) : truth(true);
        return branch(cond, env, (a) => iteration(a, count), leave);
      }
      function iteration(env: Env, count: number): Flow {
        // Reaching another iteration is a separate, mandatory unsat query.
        // A missing inductive argument can never produce a successful proof.
        if (count >= limit) return stop(true);
        const again = (after: Env) => {
          const clean = restore(after, start);
          return test(increment ? update(increment, clean) : clean, count + 1);
        };
        return run(loop.statement, env, again, { again, leave });
      }
      return ts.isDoStatement(loop) ? iteration(start, 0) : test(start, 0);
    }
    throw Error("Unsupported statement " + ts.SyntaxKind[s.kind]);
  }
  return block(body.statements, initial, implicit, {});
}
