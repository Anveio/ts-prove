import ts from "ts-parser";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import {
  choose,
  expr,
  expect,
  lit,
  truth,
  requireThat,
  type Definition,
  type Expr,
  type Sort,
  type Op,
} from "./ir.ts";

export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export type ParseOptions = { legacyBool?: boolean };
type Env = Map<string, Expr>;
type Flow = { value?: Expr; ok: Expr };
type Tag = { name: "requires" | "ensures"; text: string; line: number };
const K = ts.SyntaxKind;
const reserved = new Set([
  "result",
  "u32",
  "index53",
  "Math",
  "Number",
  "Object",
  "NaN",
  "Infinity",
  "eval",
  "arguments",
]);
function source(file: string, code: string) {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const errors = (sf as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics;
  if (errors.length)
    throw Error(file + " parse error: " + ts.flattenDiagnosticMessageText(errors[0].messageText, " "));
  return sf;
}
function ident(n: ts.Node) {
  requireThat(
    ts.isIdentifier(n) && n.getText() === n.text && /^[A-Za-z_$][\w$]*$/.test(n.text),
    "Expected a plain identifier",
  );
  return n.text;
}
function line(sf: ts.SourceFile, pos: number) {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}
function contractExpression(text: string) {
  requireThat(!text.includes("//") && !text.includes("/*"), "No comments inside a contract");
  const sf = source("clause.ts", "(" + text + ");");
  const s = sf.statements[0];
  requireThat(
    sf.statements.length === 1 && ts.isExpressionStatement(s) && ts.isParenthesizedExpression(s.expression),
    "Expected exactly one predicate",
  );
  return s.expression.expression;
}
function tags(sf: ts.SourceFile, n: ts.Node, seen: Set<number>): Tag[] {
  const all: Tag[] = [];
  for (const r of ts.getLeadingCommentRanges(sf.text, n.getFullStart()) ?? []) {
    const raw = sf.text.slice(r.pos, r.end);
    if (!raw.startsWith("/**") || !/@(?:requires|ensures)\b/.test(raw)) continue;
    const rows = raw.slice(3, -2).split(/\r\n|[\r\n\u2028\u2029]/);
    let inside = false,
      offset = r.pos + 3;
    for (const row of rows) {
      const text = row.replace(/^\s*\*?\s*/, "").trimEnd();
      if (text.startsWith("@")) {
        inside = false;
        let consumed = 0;
        for (const m of text.matchAll(/@([A-Za-z][\w-]*)\b([^@]*)/g)) {
          requireThat(m.index === consumed, "Malformed tag in contract block");
          consumed += m[0].length;
          const key = m[1];
          if (key === "requires" || key === "ensures") {
            requireThat(m[2].trim(), "Empty @" + key);
            const pos = offset + row.indexOf(text) + m.index!;
            seen.add(pos);
            all.push({ name: key, text: m[2].trim(), line: line(sf, pos) });
            inside = true;
          } else
            requireThat(
              [
                "param",
                "returns",
                "return",
                "type",
                "example",
                "see",
                "link",
                "deprecated",
                "throws",
                "category",
                "name",
                "description",
                "summary",
              ].includes(key),
              "Unrecognized @" + key + " in contract block",
            );
        }
        requireThat(consumed === text.length, "Malformed tag in contract block");
      } else if (inside && text) throw Error("Write each contract on one line");
      offset += row.length + (sf.text.startsWith("\r\n", offset + row.length) ? 2 : 1);
    }
  }
  return all;
}
function namedConstant(sf: ts.SourceFile, name: string, includes: ReadonlyMap<string, string>) {
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const imports = st.importClause?.namedBindings;
    if (!imports || !ts.isNamedImports(imports)) continue;
    const binding = imports.elements.find((x) => x.name.text === name);
    if (!binding) continue;
    // A nested namespace can bind the same spelling as a file-level import.
    // Refuse ambiguous names instead of proving the wrong implementation.
    requireThat(!hasBinding(sf, name, binding), "Shadowed numeric import " + name);
    const path = st.moduleSpecifier.text;
    requireThat(
      !st.importClause!.isTypeOnly && !binding.isTypeOnly && !st.attributes && /^\.{1,2}\//.test(path),
      "Only relative value imports of numeric constants are supported",
    );
    const file = resolve(dirname(sf.fileName), path);
    const text = includes.get(file);
    requireThat(text !== undefined, "Supply --include " + file + " to resolve " + name);
    const target = source(file, text);
    const actual = binding.propertyName?.text ?? name;
    const symbols = target.statements.flatMap((s) =>
      ts.isVariableStatement(s) &&
      s.modifiers?.some((m) => m.kind === K.ExportKeyword) &&
      !(s.declarationList.flags & ts.NodeFlags.Using) &&
      s.declarationList.flags & ts.NodeFlags.Const
        ? s.declarationList.declarations.filter((d) => ts.isIdentifier(d.name) && d.name.text === actual)
        : [],
    );
    const init = symbols[0]?.initializer;
    requireThat(
      symbols.length === 1 && init && ts.isNumericLiteral(init),
      "Expected one exported numeric literal for " + name,
    );
    requireThat(!/^0[0-9]/.test(init.getText()), "Ambiguous numeric import");
    return { name, file, value: Number(init.text), sha256: hash(text) };
  }
  throw Error("Unsupported free variable " + name);
}
function hasBinding(sf: ts.SourceFile, name: string, except?: ts.Node) {
  let shadowed = false;
  function visit(n: ts.Node) {
    if (ts.isIdentifier(n) && n.text === name) {
      const p = n.parent;
      if (
        p !== except &&
        (p as ts.NamedDeclaration).name === n &&
        !ts.isPropertyAccessExpression(p) &&
        !ts.isPropertyAssignment(p) &&
        !ts.isMethodDeclaration(p) &&
        !ts.isPropertyDeclaration(p)
      )
        shadowed = true;
    }
    if (!shadowed) ts.forEachChild(n, visit);
  }
  visit(sf);
  return shadowed;
}
type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration;
function readBody(
  sf: ts.SourceFile,
  n: ts.Statement | ts.MethodDeclaration,
  scope: string,
  includes: ReadonlyMap<string, string>,
  options: ParseOptions,
) {
  let fn: Fn, name: string;
  if (ts.isVariableStatement(n))
    requireThat(!(n.declarationList.flags & ts.NodeFlags.Using), "Resource disposal is unsupported");
  if (ts.isFunctionDeclaration(n) && n.name) {
    fn = n;
    name = ident(n.name);
  } else if (ts.isMethodDeclaration(n) && n.modifiers?.some((m) => m.kind === K.StaticKeyword)) {
    fn = n;
    name = ident(n.name);
  } else if (ts.isVariableStatement(n) && n.declarationList.declarations.length === 1) {
    const d = n.declarationList.declarations[0];
    name = ident(d.name);
    requireThat(
      d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)),
      "Expected one function initializer",
    );
    fn = d.initializer;
  } else throw Error("Attach contracts to a named function or one function-valued variable");
  requireThat(
    fn.body &&
      !fn.asteriskToken &&
      !fn.modifiers?.some((m) => m.kind === K.AsyncKeyword || m.kind === K.Decorator),
    "Only synchronous function bodies are supported",
  );
  requireThat(!reserved.has(name) && !fn.typeParameters, "Reserved name or generic function");
  const env: Env = new Map();
  const id = scope + name;
  const params = fn.parameters.map((p, i) => {
    const name = ident(p.name);
    requireThat(
      !p.initializer &&
        !p.dotDotDotToken &&
        !p.questionToken &&
        !p.modifiers &&
        !env.has(name) &&
        !reserved.has(name) &&
        name !== "this",
      "Unsupported or duplicate parameter " + name,
    );
    // TS's getJSDocType only consults the nearest block. A newly inserted
    // contract can sit between an existing @param block and a JS declaration.
    const docs = (n as ts.Node & { jsDoc?: ts.JSDoc[] }).jsDoc ?? [];
    const declared = docs
      .flatMap((doc) => [...(doc.tags ?? [])])
      .flatMap((tag) =>
        ts.isJSDocParameterTag(tag) && tag.name.getText() === name && tag.typeExpression
          ? [tag.typeExpression.type]
          : [],
      );
    requireThat(p.type || declared.length <= 1, "Ambiguous JSDoc type on " + name);
    const type = p.type ?? ts.getJSDocType(p);
    requireThat(
      type || !declared.length,
      "Place contracts above the original JSDoc to preserve @param types",
    );
    const oldBool = type && ts.isTypeReferenceNode(type) && type.getText() === "bool";
    if (oldBool)
      requireThat(
        options.legacyBool && !hasBinding(sf, "bool"),
        "Use --legacy-bool only for the built-in TS 0.8 bool type",
      );
    const sort: Sort =
      type?.kind === K.NumberKeyword
        ? "number"
        : type?.kind === K.BooleanKeyword || oldBool
          ? "boolean"
          : "unknown";
    requireThat(
      type && (sort !== "unknown" || type.kind === K.UnknownKeyword),
      "Expected number, boolean, or unknown on " + name,
    );
    env.set(name, { ...expr("arg", sort), value: i });
    return { name, sort };
  });
  const constants: Definition["constants"] = [];
  const bound = new Set<string>();
  // Hoisted declarations can change the meaning of earlier reads, even
  // when a declaration follows a return. Never resolve these as imports.
  function collectBindings(node: ts.Node) {
    requireThat(
      !ts.isFunctionDeclaration(node) &&
        !ts.isClassDeclaration(node) &&
        !ts.isModuleDeclaration(node) &&
        !ts.isEnumDeclaration(node),
      "Nested declarations are unsupported",
    );
    if (ts.isVariableDeclarationList(node))
      requireThat(!(node.flags & ts.NodeFlags.Using), "Resource disposal is unsupported");
    if (ts.isVariableDeclaration(node)) {
      const name = ident(node.name);
      requireThat(!env.has(name), "Local rebinds parameter " + name);
      bound.add(name);
    }
    ts.forEachChild(node, collectBindings);
  }
  collectBindings(fn.body);
  if (ts.isFunctionExpression(fn) && fn.name) bound.add(ident(fn.name));
  const builtins = new Set<string>();
  function intrinsic(name: string) {
    if (!builtins.has(name)) requireThat(!hasBinding(sf, name), "Shadowed builtin " + name);
    builtins.add(name);
  }
  function read(x: ts.Expression, e: Env, spec = false): Expr {
    const sub = (y: ts.Expression) => read(y, e, spec);
    if (ts.isParenthesizedExpression(x)) return sub(x.expression);
    if (ts.isNumericLiteral(x)) {
      requireThat(!/^0[0-9]/.test(x.getText()), "Legacy octal is ambiguous");
      return lit(Number(x.text));
    }
    if (x.kind === K.TrueKeyword || x.kind === K.FalseKeyword) return truth(x.kind === K.TrueKeyword);
    if (ts.isIdentifier(x)) {
      const name = ident(x);
      const local = e.get(name);
      if (local) return local;
      if (name === "NaN" || name === "Infinity") {
        intrinsic(name);
        return lit(name === "NaN" ? NaN : Infinity);
      }
      requireThat(!bound.has(name) && !reserved.has(name), "Unbound or shadowed name " + name);
      const found = constants.find((c) => c.name === name) ?? namedConstant(sf, name, includes);
      if (!constants.includes(found)) constants.push(found);
      return lit(found.value);
    }
    if (ts.isConditionalExpression(x)) return choose(sub(x.condition), sub(x.whenTrue), sub(x.whenFalse));
    if (ts.isPrefixUnaryExpression(x)) {
      const a = sub(x.operand);
      if (x.operator === K.ExclamationToken) return expr("!", "boolean", expect(a, "boolean"));
      if (x.operator === K.MinusToken) return expr("neg", "number", expect(a, "number"));
      if (x.operator === K.PlusToken) return expect(a, "number");
    }
    if (ts.isBinaryExpression(x)) {
      const op = x.operatorToken.getText() as Op;
      if (
        ts.isTypeOfExpression(x.left) &&
        ts.isStringLiteral(x.right) &&
        x.right.text === "number" &&
        (op === "===" || op === "!==")
      ) {
        const test = expr("isNumber", "boolean", sub(x.left.expression));
        return op === "===" ? test : expr("!", "boolean", test);
      }
      const a = sub(x.left);
      let rightEnv = e;
      // Exactly this short-circuit test proves the right operand sees a number.
      if (op === "&&" && a.op === "isNumber" && a.args[0].sort === "unknown" && a.args[0].op === "arg") {
        rightEnv = new Map(e);
        const ref = a.args[0];
        rightEnv.set(params[ref.value!].name, { ...ref, sort: "number" });
      }
      const b = read(x.right, rightEnv, spec);
      if (op === "&&" || op === "||") return expr(op, "boolean", expect(a, "boolean"), expect(b, "boolean"));
      if (op === "===" || op === "!==") {
        requireThat(
          a.sort === b.sort && a.sort !== "unknown",
          "Strict equality requires like primitive operands",
        );
        return expr(op, "boolean", a, b);
      }
      if (["+", "-", "*", "/", "<", "<=", ">", ">="].includes(op))
        return expr(
          op,
          ["<", "<=", ">", ">="].includes(op) ? "boolean" : "number",
          expect(a, "number"),
          expect(b, "number"),
        );
    }
    if (ts.isCallExpression(x) && !x.questionDotToken && !x.typeArguments) {
      const args = x.arguments.map(sub);
      if (spec && ts.isIdentifier(x.expression) && ["u32", "index53"].includes(x.expression.text)) {
        requireThat(args.length === 1, "Expected one domain argument");
        return expr(ident(x.expression) as Op, "boolean", expect(args[0], "number"));
      }
      if (ts.isPropertyAccessExpression(x.expression) && !x.expression.questionDotToken) {
        const obj = ident(x.expression.expression),
          fn = ident(x.expression.name) as Op;
        intrinsic(obj);
        if (
          obj === "Number" &&
          ["isNaN", "isFinite", "isSafeInteger", "isInteger"].includes(fn) &&
          args.length === 1
        )
          return expr(fn, "boolean", ...args);
        if (obj === "Object" && fn === "is" && args.length === 2)
          return expr(fn, "boolean", ...args.map((a) => expect(a, "number")));
        if (
          obj === "Math" &&
          ((["min", "max"].includes(fn) && args.length === 2) ||
            (["floor", "abs", "trunc", "ceil"].includes(fn) && args.length === 1))
        )
          return expr(fn, "number", ...args.map((a) => expect(a, "number")));
      }
    }
    throw Error("Unsupported " + ts.SyntaxKind[x.kind] + " near " + x.getText().slice(0, 70));
  }
  let remaining = 4096;
  function flow(stmts: readonly ts.Statement[], e: Env): Flow {
    requireThat(--remaining > 0, "Too many branch continuations");
    const [s, ...more] = stmts;
    requireThat(s, "Implicit return or incomplete path");
    if (ts.isReturnStatement(s) && s.expression) {
      return { value: read(s.expression, e), ok: truth(true) };
    }
    if (ts.isThrowStatement(s)) {
      // The exception itself need not be constructed on a verified path.
      return { ok: truth(false) };
    }
    if (ts.isVariableStatement(s) && s.declarationList.declarations.length === 1) {
      const v = s.declarationList.declarations[0],
        name = ident(v.name);
      requireThat(
        v.initializer &&
          !e.has(name) &&
          (name === "result" || !reserved.has(name)) &&
          !constants.some((c) => c.name === name),
        "Expected a fresh, initialized local",
      );
      const a = read(v.initializer, e);
      return flow(more, new Map(e).set(name, a));
    }
    if (ts.isIfStatement(s)) {
      const cond = expect(read(s.expression, e), "boolean");
      const branch = (b?: ts.Statement): Flow => {
        const branch = b ? (ts.isBlock(b) ? [...b.statements] : [b]) : [];
        requireThat(
          !branch.some((x) => ts.isVariableStatement(x)),
          "Branch-local declarations are not supported",
        );
        return flow([...branch, ...more], e);
      };
      const a = branch(s.thenStatement),
        b = branch(s.elseStatement);
      return {
        ok: choose(cond, a.ok, b.ok),
        value: a.value && b.value ? choose(cond, a.value, b.value) : (a.value ?? b.value),
      };
    }
    throw Error("Unsupported statement " + ts.SyntaxKind[s.kind]);
  }
  const checked = ts.isBlock(fn.body)
    ? flow([...fn.body.statements], env)
    : { value: read(fn.body, env), ok: truth(true) };
  const body = checked.value;
  requireThat(body && body.sort !== "unknown", "No primitive return");
  function clauses(t: Tag[], kind: Tag["name"]) {
    const local = new Map(env);
    if (kind === "ensures") local.set("result", expr("result", body!.sort));
    return t
      .filter((x) => x.name === kind)
      .map((x) => {
        try {
          return {
            label: x.text,
            line: x.line,
            expr: expect(read(contractExpression(x.text), local, true), "boolean"),
          };
        } catch (err) {
          throw Error("line " + x.line + " @" + kind + " " + (err as Error).message);
        }
      });
  }
  return {
    name: id,
    line: line(sf, n.getStart()),
    file: sf.fileName,
    params,
    body,
    clauses,
    constants,
    returns: checked.ok,
  };
}
type Target = ts.Statement | ts.MethodDeclaration;
export function assessBody(sf: ts.SourceFile, n: Target, options: ParseOptions = {}) {
  const { body } = readBody(sf, n, "", new Map(), options);
  return body.sort;
}
function parseDefinition(
  sf: ts.SourceFile,
  n: Target,
  t: Tag[],
  scope: string,
  includes: ReadonlyMap<string, string>,
  options: ParseOptions,
): Definition {
  const { clauses, ...def } = readBody(sf, n, scope, includes, options);
  const requires = clauses(t, "requires"),
    ensures = clauses(t, "ensures");
  requireThat(ensures.length, "Missing @ensures");
  return { ...def, requires, ensures, sha256: hash(sf.text) };
}
export function parse(
  file: string,
  text: string,
  includes: ReadonlyMap<string, string> = new Map(),
  options: ParseOptions = {},
): Definition[] {
  const sf = source(file, text);
  requireThat(!sf.isDeclarationFile, "Declaration files have no executable implementation");
  const seen = new Set<number>(),
    defs: Definition[] = [];
  function visit(statements: ts.NodeArray<ts.Statement>, scope: string) {
    for (const n of statements) {
      try {
        const t = tags(sf, n, seen);
        if (t.length) defs.push(parseDefinition(sf, n, t, scope, includes, options));
        if (ts.isClassDeclaration(n) && n.name) {
          for (const method of n.members) {
            if (!ts.isMethodDeclaration(method)) continue;
            const contract = tags(sf, method, seen);
            if (contract.length)
              defs.push(
                parseDefinition(sf, method, contract, scope + ident(n.name) + ".", includes, options),
              );
          }
        }
        if (ts.isModuleDeclaration(n) && ts.isIdentifier(n.name) && n.body && ts.isModuleBlock(n.body))
          visit(n.body.statements, scope + n.name.text + ".");
      } catch (err) {
        throw Error(file + ":" + line(sf, n.getStart()) + " " + (err as Error).message);
      }
    }
  }
  visit(sf.statements, "");
  for (const m of text.matchAll(/@(?:requires?|ensures?|requi?res|ensurs|precondition|postcondition)\b/gi)) {
    requireThat(
      seen.has(m.index!),
      file + ":" + line(sf, m.index!) + " Misplaced or unknown contract " + m[0],
    );
  }
  requireThat(defs.length, file + " has no contracts");
  requireThat(new Set(defs.map((d) => d.name)).size === defs.length, "Duplicate annotated name");
  return defs;
}
