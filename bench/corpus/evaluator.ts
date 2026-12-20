// Independent, concrete test oracle. Walk the TypeScript AST directly and
// apply the host's JS operators. No eval, import, or execution of source text.
import assert from "node:assert/strict";
import ts from "ts-parser";
const K = ts.SyntaxKind;
type Bindings = Map<string, any>;
const thrown = Symbol(),
  exceeded = Symbol();
type Control = { type: "return"; value: any } | { type: "break" | "continue" } | void;
export type Observation = { kind: "value"; value: any } | { kind: "throw" | "bound" };
function binary(op: string, a: any, b: any): any {
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return a / b;
    case "%":
      return a % b;
    case "&":
      return a & b;
    case "|":
      return a | b;
    case "^":
      return a ^ b;
    case "<<":
      return a << b;
    case ">>":
      return a >> b;
    case ">>>":
      return a >>> b;
    case "===":
      return a === b;
    case "!==":
      return a !== b;
    case "==":
      return a == b;
    case "!=":
      return a != b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    default:
      throw Error("Unexpected runtime operator " + op);
  }
}
function builtin(object: string, key: string, args: any[]) {
  const allowed: Record<string, any> = {
    Math: {
      abs: Math.abs,
      ceil: Math.ceil,
      floor: Math.floor,
      min: Math.min,
      max: Math.max,
      trunc: Math.trunc,
      imul: Math.imul,
      fround: Math.fround,
      clz32: Math.clz32,
      round: Math.round,
      sign: Math.sign,
    },
    Array: { isArray: Array.isArray },
    Number: {
      isInteger: Number.isInteger,
      isNaN: Number.isNaN,
      isSafeInteger: Number.isSafeInteger,
      isFinite: Number.isFinite,
    },
    Object: { is: Object.is },
  };
  assert.ok(Object.hasOwn(allowed, object) && Object.hasOwn(allowed[object], key));
  return allowed[object][key](...args);
}
function literal(sf: ts.SourceFile, name: string) {
  for (const s of sf.statements)
    if (ts.isVariableStatement(s) && s.declarationList.flags & ts.NodeFlags.Const) {
      const d = s.declarationList.declarations[0];
      if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) return d.initializer;
    }
  throw Error("Unknown reference in test oracle " + name);
}
function execute(
  fn: ts.FunctionLikeDeclaration,
  args: any[],
  limit: number,
  dependencies?: Map<string, string>,
): any {
  const env: Bindings = new Map();
  const sf = fn.getSourceFile();
  function dependency(name: string) {
    const node = literal(sf, name);
    dependencies?.set(name, node.getText(sf));
    return node;
  }
  function read(x: ts.Expression): any {
    if (
      ts.isParenthesizedExpression(x) ||
      ts.isNonNullExpression(x) ||
      ts.isAsExpression(x) ||
      ts.isTypeAssertionExpression(x) ||
      ts.isSatisfiesExpression(x)
    )
      return read(x.expression);
    if (ts.isNumericLiteral(x)) return Number(x.getText(sf).replaceAll("_", ""));
    if (ts.isBigIntLiteral(x)) return BigInt(x.getText(sf).slice(0, -1).replaceAll("_", ""));
    if (ts.isStringLiteralLike(x)) return x.text;
    if (ts.isTemplateExpression(x)) {
      let result = x.head.text;
      for (const p of x.templateSpans) result += String(read(p.expression)) + p.literal.text;
      return result;
    }
    if (x.kind === K.TrueKeyword) return true;
    if (x.kind === K.FalseKeyword) return false;
    if (x.kind === K.NullKeyword) return null;
    if (ts.isIdentifier(x)) {
      if (env.has(x.text)) return env.get(x.text);
      if (x.text === "undefined") return undefined;
      if (x.text === "NaN") return NaN;
      if (x.text === "Infinity") return Infinity;
      return read(dependency(x.text));
    }
    if (ts.isConditionalExpression(x)) return read(x.condition) ? read(x.whenTrue) : read(x.whenFalse);
    if (ts.isVoidExpression(x)) return void read(x.expression);
    if (ts.isTypeOfExpression(x)) return typeof read(x.expression);
    if (ts.isPrefixUnaryExpression(x)) {
      const a = read(x.operand);
      switch (x.operator) {
        case K.PlusToken:
          return +a;
        case K.MinusToken:
          return -a;
        case K.ExclamationToken:
          return !a;
        case K.TildeToken:
          return ~a;
      }
    }
    if (ts.isObjectLiteralExpression(x)) {
      const out: Record<string, any> = Object.create(null);
      for (const m of x.properties) {
        if (ts.isSpreadAssignment(m)) {
          Object.assign(out, read(m.expression));
          continue;
        }
        assert.ok(ts.isShorthandPropertyAssignment(m) || ts.isPropertyAssignment(m));
        assert.ok(ts.isStringLiteral(m.name) || ts.isIdentifier(m.name));
        out[m.name.text] = ts.isShorthandPropertyAssignment(m) ? read(m.name) : read(m.initializer);
      }
      return out;
    }
    if (ts.isArrayLiteralExpression(x)) {
      const items: any[] = [];
      for (const element of x.elements) {
        if (ts.isSpreadElement(element)) items.push(...read(element.expression));
        else items.push(read(element));
      }
      return items;
    }
    if (ts.isElementAccessExpression(x)) return read(x.expression)[read(x.argumentExpression)];
    if (ts.isPropertyAccessExpression(x)) {
      if (x.name.text === "length")
        return x.questionDotToken ? read(x.expression)?.length : read(x.expression).length;
      if (!["Number", "Math"].includes(x.expression.getText(sf))) {
        const obj = read(x.expression);
        assert.ok(Object.hasOwn(obj, x.name.text));
        return obj[x.name.text];
      }
      const target = x.expression.getText(sf) === "Number" ? Number : Math;
      assert.ok(["Number", "Math"].includes(x.expression.getText(sf)));
      const value = Object.getOwnPropertyDescriptor(target, x.name.text)?.value;
      assert.ok(typeof value === "number");
      return value;
    }
    if (ts.isCallExpression(x)) {
      const values = x.arguments.map(read);
      const f = x.expression;
      if (ts.isIdentifier(f)) {
        if (f.text === "Boolean") return Boolean(...values);
        if (f.text === "Number") return Number(...values);
        if (f.text === "String") return String(...values);
        const callee = dependency(f.text);
        assert.ok(ts.isArrowFunction(callee) || ts.isFunctionExpression(callee));
        return execute(callee, values, limit, dependencies);
      }
      assert.ok(ts.isPropertyAccessExpression(f));
      const object = f.expression.getText(sf),
        key = f.name.text;
      if (["Math", "Number", "Array", "Object"].includes(object)) return builtin(object, key, values);
      const s = read(f.expression);
      assert.ok(typeof s === "string");
      switch (key) {
        case "startsWith":
          return s.startsWith(values[0]);
        case "endsWith":
          return s.endsWith(values[0]);
        case "includes":
          return s.includes(values[0]);
        case "slice":
          return s.slice(values[0], values[1]);
        case "substring":
          return s.substring(values[0], values[1]);
        case "concat":
          return s.concat(...values);
        case "charCodeAt":
          return s.charCodeAt(values[0]);
        case "at":
          return s.at(values[0]);
        case "charAt":
          return s.charAt(values[0]);
      }
    }
    if (ts.isBinaryExpression(x)) {
      const a = read(x.left);
      const op = x.operatorToken.getText(sf);
      if (op === "||") return a || read(x.right);
      if (op === "&&") return a && read(x.right);
      if (op === "??") return a ?? read(x.right);
      const b = read(x.right);
      if ((op === "/" || op === "%") && b === 0n) throw thrown;
      return binary(op, a, b);
    }
    throw Error("Unhandled expression in JS oracle " + ts.SyntaxKind[x.kind]);
  }
  function declare(list: ts.VariableDeclarationList) {
    for (const d of list.declarations) {
      const v = read(d.initializer!);
      if (ts.isIdentifier(d.name)) env.set(d.name.text, v);
      else
        for (const [i, entry] of d.name.elements.entries()) {
          if (ts.isOmittedExpression(entry)) continue;
          const key = ts.isArrayBindingPattern(d.name) ? i : (entry.propertyName ?? entry.name).getText(sf);
          const value = v[key];
          env.set(
            entry.name.getText(sf),
            value === undefined && entry.initializer ? read(entry.initializer) : value,
          );
        }
    }
  }
  function update(x: ts.Expression): void {
    if (ts.isParenthesizedExpression(x)) return update(x.expression);
    if (ts.isBinaryExpression(x)) {
      if (x.operatorToken.kind === K.CommaToken) {
        update(x.left);
        update(x.right);
        return;
      }
      const name = x.left.getText(sf),
        op = x.operatorToken.getText(sf),
        b = read(x.right);
      if ((op === "/=" || op === "%=") && b === 0n) throw thrown;
      env.set(name, op === "=" ? b : binary(op.slice(0, -1), env.get(name), b));
      return;
    }
    if (ts.isPrefixUnaryExpression(x) || ts.isPostfixUnaryExpression(x)) {
      const name = x.operand.getText(sf);
      let v = env.get(name);
      if (x.operator === K.PlusPlusToken) v++;
      else v--;
      env.set(name, v);
      return;
    }
    if (!ts.isStringLiteral(x)) throw Error("Unknown expression statement in oracle");
  }
  function run(s: ts.Statement): Control {
    if (ts.isBlock(s)) {
      for (const item of s.statements) {
        const r = run(item);
        if (r) return r;
      }
      return;
    }
    if (ts.isEmptyStatement(s)) return;
    if (ts.isReturnStatement(s))
      return { type: "return", value: s.expression ? read(s.expression) : undefined };
    if (ts.isThrowStatement(s)) throw thrown;
    if (ts.isBreakStatement(s)) return { type: "break" };
    if (ts.isContinueStatement(s)) return { type: "continue" };
    if (ts.isIfStatement(s))
      return read(s.expression) ? run(s.thenStatement) : s.elseStatement ? run(s.elseStatement) : undefined;
    if (ts.isVariableStatement(s)) {
      declare(s.declarationList);
      return;
    }
    if (ts.isExpressionStatement(s)) {
      update(s.expression);
      return;
    }
    if (ts.isSwitchStatement(s)) {
      const val = read(s.expression),
        clauses = s.caseBlock.clauses;
      let at = clauses.findIndex((c) => ts.isCaseClause(c) && read(c.expression) === val);
      if (at < 0) at = clauses.findIndex(ts.isDefaultClause);
      if (at >= 0)
        for (const c of clauses.slice(at))
          for (const st of c.statements) {
            const r = run(st);
            if (r?.type === "break") return;
            if (r) return r;
          }
      return;
    }
    if (ts.isForOfStatement(s)) {
      const values = read(s.expression);
      assert.ok(Array.isArray(values) && ts.isVariableDeclarationList(s.initializer));
      const key = s.initializer.declarations[0].name.getText(sf);
      let i = 0;
      for (const v of values) {
        if (i++ === limit) throw exceeded;
        env.set(key, v);
        const r = run(s.statement);
        if (r?.type === "return") return r;
        if (r?.type === "break") break;
      }
      return;
    }
    if (ts.isForStatement(s) || ts.isWhileStatement(s) || ts.isDoStatement(s)) {
      if (ts.isForStatement(s) && s.initializer) {
        if (ts.isVariableDeclarationList(s.initializer)) declare(s.initializer);
        else update(s.initializer);
      }
      const condition = ts.isForStatement(s) ? s.condition : s.expression;
      let count = 0;
      while ((!count && ts.isDoStatement(s)) || !condition || read(condition)) {
        if (count++ === limit) throw exceeded;
        const r = run(s.statement);
        if (r?.type === "return") return r;
        if (r?.type === "break") break;
        if (ts.isForStatement(s) && s.incrementor) update(s.incrementor);
      }
      return;
    }
    throw Error("Unhandled statement in JS oracle " + ts.SyntaxKind[s.kind]);
  }
  for (const [i, p] of fn.parameters.entries())
    env.set(p.name.getText(sf), args[i] === undefined && p.initializer ? read(p.initializer) : args[i]);
  assert.ok(fn.body);
  if (!ts.isBlock(fn.body)) return read(fn.body);
  const result = run(fn.body);
  if (!result) return undefined;
  assert.equal(result.type, "return");
  return (result as { value: any }).value;
}
export function observe(
  fn: ts.FunctionLikeDeclaration,
  args: any[],
  limit = 8,
  dependencies?: Map<string, string>,
): Observation {
  try {
    return { kind: "value", value: execute(fn, args, limit, dependencies) };
  } catch (e) {
    if (e === thrown) return { kind: "throw" };
    if (e === exceeded) return { kind: "bound" };
    throw e;
  }
}
