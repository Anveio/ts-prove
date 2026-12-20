import { construct } from "./aggregate.ts";
import { converted, joinText, textOf, unit, segment } from "./strings.ts";
import { DataInputs, bindPattern, dataMarkers, markerPattern, receiverType } from "./data.ts";
import { fileConst, inline } from "./inline.ts";
import { execute } from "./flow.ts";
import { constant, input, typeOptions, type Option } from "./types.ts";
import {
  and,
  arithmetic,
  coalesce,
  equality,
  stringValue,
  missing,
  not,
  nullish,
  refine,
  restrict,
  tag,
  truthy,
} from "./values.ts";
import { possible } from "./ir.ts";
import { unaryMath, numberOps, numericConstants } from "./numbers.ts";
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
export type ParseOptions = { legacyBool?: boolean; unroll?: number };
type Env = Map<string, Expr>;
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
  "undefined",
  "Array",
  "eval",
  "arguments",
]);
export function source(file: string, code: string) {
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
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  for (let token = scanner.scan(); token !== K.EndOfFileToken; token = scanner.scan()) {
    requireThat(
      token !== K.SingleLineCommentTrivia && token !== K.MultiLineCommentTrivia,
      "No comments inside a contract",
    );
  }
  const sf = source("clause.ts", "(" + text + ");");
  const s = sf.statements[0];
  requireThat(
    sf.statements.length === 1 && ts.isExpressionStatement(s) && ts.isParenthesizedExpression(s.expression),
    "Expected exactly one predicate",
  );
  return s.expression.expression;
}
// A contract marker in source text is only a directive in a comment. Exclude
// literal token spans (including regexp and template chunks), never interpolations.
const marker = /@(?:requires?|ensures?|requi?res|ensurs|precondition|postcondition)\b/gi;
function literalMarkers(sf: ts.SourceFile) {
  const ignored = new Set<number>();
  function visit(n: ts.Node) {
    if (
      ts.isStringLiteralLike(n) ||
      ts.isTemplateLiteralToken(n) ||
      ts.isRegularExpressionLiteral(n) ||
      ts.isJsxText(n)
    ) {
      const start = n.getStart(sf);
      for (const m of sf.text.slice(start, n.end).matchAll(marker)) ignored.add(start + m.index!);
    } else ts.forEachChild(n, visit);
  }
  visit(sf);
  return ignored;
}
function tagPieces(text: string) {
  const pieces: { key: string; value: string; index: number }[] = [];
  let i = 0;
  while (i < text.length) {
    const match = /^@([A-Za-z][\w-]*)\b/.exec(text.slice(i));
    requireThat(match, "Malformed tag in contract block");
    const index = i;
    i += match[0].length;
    const start = i;
    let quote = "";
    const predicate = match[1] === "requires" || match[1] === "ensures";
    while (i < text.length) {
      const c = text[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = "";
      } else if (c === "@") break;
      else if (predicate && (c === "'" || c === '"' || c === "`")) quote = c;
      i++;
    }
    requireThat(!quote, "Unclosed string in contract");
    pieces.push({ key: match[1], value: text.slice(start, i).trim(), index });
  }
  return pieces;
}
function tags(sf: ts.SourceFile, n: ts.Node, seen: Set<number>): Tag[] {
  const all: Tag[] = [];
  // Inline callbacks can follow "(" or "return" on the same line. Inserting
  // a newline after return would change the program through ASI. Only consider
  // trailing ranges that end on the very same line as this declaration.
  const leading = ts.getLeadingCommentRanges(sf.text, n.getFullStart()) ?? [];
  const inline = (ts.getTrailingCommentRanges(sf.text, n.getFullStart()) ?? []).filter(
    (r) =>
      r.end <= n.getStart(sf) &&
      !leading.some((x) => x.pos === r.pos) &&
      !/[\r\n\u2028\u2029]/.test(sf.text.slice(r.end, n.getStart(sf))),
  );
  for (const r of [...inline, ...leading]) {
    const raw = sf.text.slice(r.pos, r.end);
    if (!raw.startsWith("/**") || !/@(?:requires|ensures)\b/.test(raw)) continue;
    const rows = raw.slice(3, -2).split(/\r\n|[\r\n\u2028\u2029]/);
    let inside = false,
      offset = r.pos + 3;
    for (const row of rows) {
      const text = row.replace(/^\s*\*?\s*/, "").trimEnd();
      if (text.startsWith("@")) {
        inside = false;
        for (const { key, value, index } of tagPieces(text)) {
          if (key === "requires" || key === "ensures") {
            requireThat(value, "Empty @" + key);
            const pos = offset + row.indexOf(text) + index;
            seen.add(pos);
            const start = pos + text.slice(index).indexOf(value, key.length + 1);
            for (const m of value.matchAll(marker)) seen.add(start + m.index!);
            all.push({ name: key, text: value, line: line(sf, pos) });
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
      !s.modifiers.some((m) => m.kind === K.DeclareKeyword) &&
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
// Conservatively reject even an unrelated same-spelling binding. Index once
// per SourceFile so large compiler bundles don't require a walk per reference.
const index = new WeakMap<ts.SourceFile, Map<string, ts.Node[]>>();
function hasBinding(sf: ts.SourceFile, name: string, except?: ts.Node) {
  let names = index.get(sf);
  if (!names) {
    const table = new Map<string, ts.Node[]>();
    function visit(n: ts.Node) {
      if (ts.isIdentifier(n)) {
        const p = n.parent;
        if (
          (p as ts.NamedDeclaration).name === n &&
          !ts.isPropertyAccessExpression(p) &&
          !ts.isPropertyAssignment(p) &&
          !ts.isMethodDeclaration(p) &&
          !ts.isPropertyDeclaration(p)
        ) {
          const list = table.get(n.text) ?? [];
          list.push(p);
          table.set(n.text, list);
        }
      }
      ts.forEachChild(n, visit);
    }
    visit(sf);
    index.set(sf, table);
    names = table;
  }
  return names.get(name)?.some((p) => p !== except) ?? false;
}
type Fn =
  | ts.FunctionDeclaration
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration;
export type Target =
  | ts.Statement
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.PropertyDeclaration
  | ts.PropertyAssignment;
export function targetOf(n: ts.FunctionLikeDeclaration): Target | undefined {
  if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessor(n)) return n;
  if (!ts.isArrowFunction(n) && !ts.isFunctionExpression(n)) return;
  const p = n.parent;
  if (
    ts.isVariableDeclaration(p) &&
    p.initializer === n &&
    ts.isVariableDeclarationList(p.parent) &&
    ts.isVariableStatement(p.parent.parent)
  )
    return p.parent.parent;
  if ((ts.isPropertyDeclaration(p) || ts.isPropertyAssignment(p)) && p.initializer === n) return p;
  return n;
}
function location(sf: ts.SourceFile, n: ts.Node) {
  const p = sf.getLineAndCharacterOfPosition(n.getStart(sf));
  return "@" + (p.line + 1) + ":" + (p.character + 1);
}
function owner(sf: ts.SourceFile, n: ts.Node) {
  let scope = "";
  for (let p = n.parent; p && !ts.isSourceFile(p); p = p.parent) {
    if (
      ts.isModuleDeclaration(p) ||
      ts.isClassLike(p) ||
      ts.isFunctionLike(p) ||
      ts.isVariableDeclaration(p)
    ) {
      const key = p.name && ts.isIdentifier(p.name) ? p.name.text : location(sf, p);
      scope = key + "." + scope;
    }
  }
  return scope;
}
function readBody(
  sf: ts.SourceFile,
  n: Target,
  scope: string,
  includes: ReadonlyMap<string, string>,
  options: ParseOptions,
  stack: Target[] = [],
  expansion = { remaining: 32, allocations: 0 },
  annotations: Tag[] = [],
) {
  requireThat(
    !stack.includes(n) && --expansion.remaining >= 0,
    "Cyclic callee or helper expansion limit reached",
  );
  for (let p = n.parent; p && !ts.isSourceFile(p); p = p.parent)
    requireThat(!ts.isWithStatement(p), "Dynamic with scopes are unsupported");
  let fn: Fn, name: string;
  if (ts.isMethodDeclaration(n) || ts.isGetAccessor(n) || ts.isPropertyDeclaration(n)) {
    requireThat(
      !ts.canHaveDecorators(n) || !ts.getDecorators(n)?.length,
      "Decorated declarations are unsupported",
    );
    const cls = n.parent;
    if (ts.isClassLike(cls)) {
      requireThat(!ts.getDecorators(cls)?.length, "Decorated classes are unsupported");
      if (!n.modifiers?.some((m) => m.kind === K.StaticKeyword)) scope += "prototype.";
    }
  }
  if (
    ts.isFunctionDeclaration(n) ||
    ts.isMethodDeclaration(n) ||
    ts.isGetAccessor(n) ||
    ts.isArrowFunction(n) ||
    ts.isFunctionExpression(n)
  ) {
    fn = n;
    name = n.name ? ident(n.name) : ts.isFunctionDeclaration(n) ? "default" : "callback" + location(sf, n);
  } else if (ts.isVariableStatement(n) || ts.isPropertyDeclaration(n) || ts.isPropertyAssignment(n)) {
    if (ts.isVariableStatement(n)) {
      requireThat(!(n.declarationList.flags & ts.NodeFlags.Using), "Resource disposal is unsupported");
      requireThat(n.declarationList.declarations.length === 1, "Attach contracts to a single binding");
    }
    const d = ts.isVariableStatement(n) ? n.declarationList.declarations[0] : n;
    name = ident(d.name);
    requireThat(
      d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)),
      "Expected one function initializer",
    );
    fn = d.initializer;
  } else throw Error("Attach contracts to a function declaration or function-valued binding");
  requireThat(
    fn.body &&
      !fn.asteriskToken &&
      !fn.modifiers?.some((m) => m.kind === K.AsyncKeyword || m.kind === K.Decorator),
    "Only synchronous function bodies are supported",
  );
  requireThat(!reserved.has(name), "Reserved name");
  const generics = new Map<string, ts.TypeNode | undefined>();
  for (const param of fn.typeParameters ?? []) generics.set(ident(param.name), param.constraint);
  const aliases = new Map<string, ts.TypeNode | undefined>();
  if (ts.isSourceFile(n.parent))
    for (const st of sf.statements)
      if (ts.isTypeAliasDeclaration(st) && !st.typeParameters && !hasBinding(sf, st.name.text, st))
        aliases.set(st.name.text, st.type);
  const assumptions: Expr[] = [];
  const env: Env = new Map();
  const id = scope + name;
  const domains: Option[][] = [];
  const markers = dataMarkers(annotations);
  const interfaces = new Map<string, ts.InterfaceDeclaration>();
  if (markers.size && ts.isSourceFile(n.parent))
    for (const s of sf.statements) {
      if (ts.isInterfaceDeclaration(s) && !s.typeParameters && !hasBinding(sf, s.name.text, s))
        interfaces.set(s.name.text, s);
    }
  const receiver = markers.get("this");
  const data = new DataInputs(
    fn.parameters.length + Number(!!receiver),
    assumptions,
    aliases,
    generics,
    interfaces,
  );
  const synthetic = new Set<string>();
  const patterns: { pattern: ts.BindingPattern; base: Expr }[] = [];
  const accesses: NonNullable<Definition["accesses"]> = [];
  let stage: { before?: number; line: number } | undefined;
  let accessGoal = truth(true);
  function access(condition: Expr) {
    accessGoal = and(accessGoal, choose(currentPath, condition, truth(true)));
  }
  function saveAccess() {
    if (accessGoal.op !== "true")
      accesses.push({
        label: "array index in bounds",
        line: stage?.line ?? line(sf, n.getStart()),
        expr: accessGoal,
        before: stage?.before,
      });
    accessGoal = truth(true);
  }
  const params = fn.parameters.map((p, i) => {
    const name = ts.isIdentifier(p.name) ? ident(p.name) : "$arg" + i;
    const shape = markers.get(name);
    if (!ts.isIdentifier(p.name)) {
      requireThat(shape, "A destructured parameter needs a plainData or dense contract for " + name);
      synthetic.add(name);
    }
    requireThat(
      (!p.dotDotDotToken || shape === "dense") &&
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
    const js = /\.[cm]?jsx?$/i.test(sf.fileName);
    // In TS files JSDoc is documentation, not a binding parameter type.
    const declaredType = p.type ?? (js ? ts.getJSDocType(p) : undefined);
    // Both [x] and {number=} admit an omitted argument. A default written
    // inside [x=3] is documentation only. Only the JS initializer runs.
    const equalsType = js && declaredType && ts.isJSDocOptionalType(declaredType) ? declaredType : undefined;
    const optionalDoc = !!equalsType || (js && ts.getJSDocParameterTags(p).some((t) => t.isBracketed));
    const type = equalsType?.type ?? declaredType;
    requireThat(
      !js || type || !declared.length,
      "Place contracts above the original JSDoc to preserve @param types",
    );
    const oldBool = type && ts.isTypeReferenceNode(type) && type.getText() === "bool";
    if (oldBool)
      requireThat(
        options.legacyBool && !hasBinding(sf, "bool"),
        "Use --legacy-bool only for the built-in TS 0.8 bool type",
      );
    const initial = p.initializer ? constant(p.initializer) : undefined;
    requireThat(!p.initializer || initial, "Unsupported parameter initializer");
    const alternatives: Option[] = oldBool
      ? [{ kind: "boolean" }]
      : !type &&
          !js &&
          // A contextually typed function expression can accept more than
          // the type of its default, e.g. (x: string|number) => unknown.
          (ts.isFunctionDeclaration(fn) || (ts.isMethodDeclaration(fn) && ts.isClassLike(fn.parent))) &&
          initial &&
          initial.sort !== "unknown" &&
          ["string", "number", "boolean", "bigint"].includes(initial.sort)
        ? [{ kind: initial.sort }]
        : typeOptions(type, generics, aliases);
    if (p.questionToken || optionalDoc || initial) alternatives.push({ kind: "undefined" });
    const domain: Option[] = shape ? [{ kind: shape === "dense" ? "array" : "object" }] : alternatives;
    domains.push(domain);
    const { parameter, effective } = input(name, i, domain, assumptions, initial);
    env.set(name, effective);
    if (shape) {
      requireThat(
        !p.initializer && !p.questionToken && !optionalDoc,
        "Data arguments must be present at entry",
      );
      data.register(shape, type, effective, name, env);
      if (!ts.isIdentifier(p.name)) patterns.push({ pattern: p.name, base: effective });
    }
    return parameter;
  });
  if (receiver) {
    requireThat(receiver === "plainData", "Only a record receiver is supported");
    const options: Option[] = [{ kind: "object" }];
    const { parameter, effective } = input("this", params.length, options, assumptions);
    domains.push(options);
    params.push(parameter);
    env.set("this", effective);
    data.register(receiver, receiverType(n), effective, "this", env);
  }
  for (const key of markers.keys())
    requireThat(
      params.some((p) => p.name === key),
      "No data parameter " + key,
    );
  let currentPath = truth(true);
  for (const { pattern, base } of patterns)
    bindPattern(
      pattern,
      base,
      env,
      data,
      (node) => {
        const key = ident(node);
        requireThat(!reserved.has(key), "Reserved binding " + key);
        return key;
      },
      access,
    );
  const constants: Definition["constants"] = [];
  const bound = new Set<string>();
  // Hoisted declarations can change the meaning of earlier reads, even
  // when a declaration follows a return. Never resolve these as imports.
  function collectBindings(node: ts.Node) {
    if (synthetic.size && ts.isIdentifier(node))
      requireThat(!synthetic.has(node.text), "Synthetic parameter is only available in the contract");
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
      const entries = ts.isIdentifier(node.name)
        ? [node.name]
        : node.name.elements.flatMap((part) => (ts.isOmittedExpression(part) ? [] : [part.name]));
      for (const local of entries) {
        const name = ident(local);
        requireThat(!env.has(name), "Local rebinds parameter " + name);
        requireThat(!bound.has(name), "Local shadows another local " + name);
        bound.add(name);
      }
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
  let safety = truth(true);
  const under = <T>(guard: Expr, readIt: () => T): T => {
    const old = currentPath;
    currentPath = and(old, guard);
    try {
      return readIt();
    } finally {
      currentPath = old;
    }
  };
  function protect(goal: Expr) {
    safety = and(safety, choose(currentPath, goal, truth(true)));
  }
  function read(x: ts.Expression, e: Env, spec = false): Expr {
    const sub = (y: ts.Expression) => read(y, e, spec);
    const obligation = (goal: Expr) => {
      requireThat(!spec, "Contract expressions must be total. Avoid a partial operation in this predicate.");
      protect(goal);
    };
    if (
      ts.isParenthesizedExpression(x) ||
      ts.isSatisfiesExpression(x) ||
      ts.isAsExpression(x) ||
      ts.isTypeAssertionExpression(x) ||
      ts.isNonNullExpression(x)
    )
      return sub(x.expression);
    const v = constant(x);
    if (v) return v;
    if (x.kind === K.ThisKeyword && receiver) return e.get("this")!;
    if (ts.isIdentifier(x)) {
      const name = ident(x);
      requireThat(spec || !synthetic.has(name), "Synthetic parameter is only available in the contract");
      const local = e.get(name);
      if (local) return local;
      if (name === "undefined") {
        intrinsic(name);
        return missing();
      }
      if (name === "NaN" || name === "Infinity") {
        intrinsic(name);
        return lit(name === "NaN" ? NaN : Infinity);
      }
      requireThat(!bound.has(name) && !reserved.has(name), "Unbound or shadowed name " + name);
      const localConst = fileConst(sf, name);
      if (localConst && !hasBinding(sf, name, localConst.decl)) {
        const scalar = constant(localConst.value);
        if (scalar) return scalar;
      }
      const found = constants.find((c) => c.name === name) ?? namedConstant(sf, name, includes);
      if (!constants.includes(found)) constants.push(found);
      return lit(found.value);
    }
    if (ts.isTemplateExpression(x)) {
      const parts = [stringValue(x.head.text)];
      for (const part of x.templateSpans)
        parts.push(textOf(sub(part.expression)), stringValue(part.literal.text));
      return joinText(parts, obligation);
    }
    if (ts.isObjectLiteralExpression(x) || ts.isArrayLiteralExpression(x)) {
      requireThat(!spec, "Specifications cannot create reference values");
      return construct(x, sub, ++expansion.allocations);
    }
    if (ts.isElementAccessExpression(x)) {
      let base = sub(x.expression);
      if (base.op === "result" && data.has(body!)) base = body!;
      if (base.sort === "string") return unit(base, "bracket", sub(x.argumentExpression));
      if (ts.isStringLiteral(x.argumentExpression) && data.has(base)) {
        const k = x.argumentExpression.text;
        if (/^(0|[1-9][0-9]*)$/.test(k)) return data.element(base, lit(Number(k)), e, access);
        return data.property(base, k, e);
      }
      const key = sub(x.argumentExpression);
      return data.element(base, key, e, access);
    }
    if (ts.isPropertyAccessExpression(x)) {
      const key = ident(x.name);
      if (ts.isIdentifier(x.expression) && !x.questionDotToken) {
        const obj = ident(x.expression);
        if (Object.hasOwn(numericConstants, obj + "." + key)) {
          intrinsic(obj);
          return lit(numericConstants[obj + "." + key]);
        }
      }
      let obj = sub(x.expression);
      if (obj.op === "result" && data.has(body!)) obj = body!;
      if (data.has(obj)) return data.property(obj, key, e);
      if (key === "length") {
        const target = x.questionDotToken ? restrict(obj, ["string"]) : obj;
        requireThat(
          !x.questionDotToken || possible(obj).every((k) => ["string", "null", "undefined"].includes(k)),
          "Cannot infer the type of an optional length",
        );
        const length = expr("length", "number", expect(target, "string"));
        return x.questionDotToken ? choose(nullish(obj), missing(), length) : length;
      }
      throw Error("Unsupported property " + key);
    }
    if (ts.isVoidExpression(x)) {
      sub(x.expression);
      return missing();
    }
    if (ts.isTypeOfExpression(x)) return expr("typeOf", "string", sub(x.expression));
    if (ts.isConditionalExpression(x)) {
      const c = truthy(sub(x.condition));
      return choose(
        c,
        under(c, () => read(x.whenTrue, refine(e, c, true), spec)),
        under(not(c), () => read(x.whenFalse, refine(e, c, false), spec)),
      );
    }
    if (ts.isPrefixUnaryExpression(x)) {
      const a = sub(x.operand);
      if (x.operator === K.ExclamationToken) return not(truthy(a));
      if (x.operator === K.TildeToken) return expr("~", "number", expect(a, "number"));
      if (x.operator === K.MinusToken)
        return a.sort === "bigint" ? expr("neg", "bigint", a) : expr("neg", "number", expect(a, "number"));
      if (x.operator === K.PlusToken) return expect(a, "number");
    }
    if (ts.isBinaryExpression(x)) {
      const token = x.operatorToken.getText();
      const a = sub(x.left);
      if (token === "&&" || token === "||" || token === "??") {
        const c = token === "??" ? nullish(a) : truthy(a);
        const yes = token !== "||";
        const b = under(yes ? c : not(c), () => read(x.right, refine(e, c, yes), spec));
        if (token === "??") return coalesce(a, b);
        if (a.sort === "boolean" && b.sort === "boolean") return expr(token, "boolean", a, b);
        return yes ? choose(c, b, a) : choose(c, a, b);
      }
      const op = token as Op;
      const b = sub(x.right);
      if (["===", "!==", "==", "!="].includes(op)) return equality(op, a, b);
      if (numberOps.has(op) || ["<", "<=", ">", ">="].includes(op)) return arithmetic(op, a, b, obligation);
    }
    if (ts.isCallExpression(x) && !x.questionDotToken && !x.typeArguments) {
      const args = x.arguments.map(sub);
      if (spec && ts.isIdentifier(x.expression) && ["u32", "index53"].includes(x.expression.text)) {
        requireThat(args.length === 1, "Expected one domain argument");
        return expr(ident(x.expression) as Op, "boolean", expect(args[0], "number"));
      }
      if (ts.isIdentifier(x.expression) && ["Boolean", "String", "Number"].includes(x.expression.text)) {
        const name = ident(x.expression);
        intrinsic(name);
        return converted(name, args);
      }
      if (!spec && ts.isIdentifier(x.expression)) {
        const key = ident(x.expression);
        const helper = fileConst(sf, key);
        if (helper && (ts.isArrowFunction(helper.value) || ts.isFunctionExpression(helper.value))) {
          requireThat(
            !e.has(key) && !bound.has(key) && !hasBinding(sf, key, helper.decl),
            "Shadowed helper " + key,
          );
          const def = readBody(sf, helper.statement, "", includes, options, [...stack, n], expansion);
          for (const c of def.constants)
            if (!constants.some((other) => other.file === c.file && other.name === c.name)) constants.push(c);
          return inline(def, args, protect);
        }
      }
      if (ts.isPropertyAccessExpression(x.expression) && !x.expression.questionDotToken) {
        const receiver = x.expression.expression,
          fn = ident(x.expression.name) as Op | "substring" | "at";
        if (ts.isIdentifier(receiver) && ["Number", "Object", "Math", "Array"].includes(receiver.text)) {
          const obj = ident(receiver);
          intrinsic(obj);
          if (
            obj === "Number" &&
            ["isNaN", "isFinite", "isSafeInteger", "isInteger"].includes(fn) &&
            args.length === 1
          )
            return expr(fn as Op, "boolean", args[0]);
          if (obj === "Array" && x.expression.name.text === "isArray" && args.length === 1)
            return tag(args[0], ["array"]);
          if (obj === "Object" && fn === "is" && args.length === 2) return equality("is", args[0], args[1]);
          if (obj === "Math") {
            if ((fn === "min" || fn === "max") && args.length >= 2)
              return args.map((a) => expect(a, "number")).reduce((a, b) => expr(fn, "number", a, b));
            if ((fn === "imul" && args.length === 2) || (unaryMath.has(fn) && args.length === 1))
              return expr(fn as Op, "number", ...args.map((a) => expect(a, "number")));
          }
        } else if (
          [
            "startsWith",
            "endsWith",
            "includes",
            "slice",
            "substring",
            "charAt",
            "charCodeAt",
            "at",
            "concat",
          ].includes(fn)
        ) {
          const input = expect(sub(receiver), "string");
          if (["startsWith", "endsWith", "includes"].includes(fn) && args.length === 1)
            return expr(fn as Op, "boolean", input, expect(args[0], "string"));
          if ((fn === "charAt" || fn === "charCodeAt" || fn === "at") && args.length <= 1)
            return unit(input, fn, args[0]);
          if (fn === "slice" || fn === "substring") return segment(input, fn, args);
          if (fn === "concat") return joinText([input, ...args.map(textOf)], obligation);
        }
      }
    }
    throw Error("Unsupported " + ts.SyntaxKind[x.kind] + " near " + x.getText().slice(0, 70));
  }
  const checked = execute(fn.body, env, {
    ident,
    read,
    under,
    protect,
    data,
    access,
    limit: options.unroll ?? 8,
    validLocal: (name) =>
      (name === "result" || !reserved.has(name)) && !constants.some((c) => c.name === name),
  });
  saveAccess();
  const body = checked.value ?? (checked.bounded.op === "false" ? missing() : undefined);
  requireThat(body, "No return value");
  function clauses(t: Tag[], kind: Tag["name"]) {
    const local = new Map(env);
    if (kind === "ensures") local.set("result", { ...expr("result", body!.sort), kinds: body!.kinds });
    return t
      .filter((x) => x.name === kind)
      .map((x, i) => {
        try {
          const declaration = kind === "requires" ? x.text.match(markerPattern) : null;
          stage = { line: x.line, before: kind === "requires" ? i : undefined };
          const value = declaration
            ? tag(env.get(declaration[2])!, [declaration[1] === "dense" ? "array" : "object"])
            : expect(read(contractExpression(x.text), local, true), "boolean");
          saveAccess();
          return { label: x.text, line: x.line, expr: value };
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
    domains,
    clauses,
    fields: data.fields,
    projections: data.projections,
    accesses,
    finish: () => data.finish(),
    constants,
    assumptions,
    returns: and(checked.ok, safety),
    bounded: checked.bounded,
    unroll: options.unroll ?? 8,
  };
}
// Untagged body snapshots are only for the inventory and concrete differential
// tests. A normal CLI proof always goes through parseDefinition and its clauses.
export function inspectBody(sf: ts.SourceFile, n: Target, options: ParseOptions = {}) {
  const { clauses, domains, finish, ...body } = readBody(sf, n, "", new Map(), options);
  return { domains, body };
}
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
  const { clauses, domains, finish, ...def } = readBody(
    sf,
    n,
    scope,
    includes,
    options,
    [],
    { remaining: 32, allocations: 0 },
    t,
  );
  const requires = clauses(t, "requires"),
    ensures = clauses(t, "ensures");
  requireThat(ensures.length, "Missing @ensures");
  finish();
  return { ...def, requires, ensures, sha256: hash(sf.text) };
}
// Derive checks directly from explicit source signatures. This path never
// discovers or assumes a JSDoc precondition. It checks the full declared domain.
export function fromSignature(
  sf: ts.SourceFile,
  target: Target,
  properties: string[],
  options: ParseOptions = {},
) {
  const tags: Tag[] = properties.map((text) => ({
    name: "ensures",
    text,
    line: line(sf, target.getStart(sf)),
  }));
  return parseDefinition(sf, target, tags, owner(sf, target), new Map(), options);
}
export function parse(
  file: string,
  text: string,
  includes: ReadonlyMap<string, string> = new Map(),
  options: ParseOptions = {},
): Definition[] {
  const sf = source(file, text);
  requireThat(!sf.isDeclarationFile, "Declaration files have no executable implementation");
  const seen = literalMarkers(sf),
    defs: Definition[] = [];
  const scopes = new Map<string, Map<ts.Node, { d: Definition; pos: string }>>();
  function visit(n: ts.Node) {
    if (ts.isFunctionLike(n) && "body" in n && n.body) {
      const entry = targetOf(n);
      if (entry)
        try {
          const clauses = tags(sf, entry, seen);
          if (clauses.length) {
            const d = parseDefinition(sf, entry, clauses, owner(sf, entry), includes, options);
            const peers = scopes.get(d.name) ?? new Map<ts.Node, { d: Definition; pos: string }>();
            requireThat(!peers.has(entry.parent), "Duplicate annotated name in the same scope " + d.name);
            peers.set(entry.parent, { d, pos: location(sf, entry) });
            scopes.set(d.name, peers);
            defs.push(d);
          }
        } catch (err) {
          throw Error(file + ":" + line(sf, entry.getStart()) + " " + (err as Error).message);
        }
    }
    ts.forEachChild(n, visit);
  }
  visit(sf);
  for (const m of text.matchAll(marker)) {
    requireThat(
      seen.has(m.index!),
      file + ":" + line(sf, m.index!) + " Misplaced or unknown contract " + m[0],
    );
  }
  requireThat(defs.length, file + " has no contracts");
  // Separately scoped helpers can share the same display name. Their source
  // positions give proof reports stable, unambiguous attribution in this file.
  for (const peers of scopes.values())
    if (peers.size > 1) for (const { d, pos } of peers.values()) d.name += pos;
  requireThat(new Set(defs.map((d) => d.name)).size === defs.length, "Duplicate annotated name");
  return defs;
}
