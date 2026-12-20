import ts from "ts-parser";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assessBody, targetOf, type Target, type ParseOptions } from "./parse.ts";
import { requireThat, type Sort } from "./ir.ts";

type Assessor = (sf: ts.SourceFile, n: Target, options: ParseOptions) => Sort;
export type BodyRow = {
  line: number;
  column: number;
  name: string;
  kind: string;
  features: string[];
  reason: string;
  sort?: Sort;
};
type Counts = Record<string, number>;
export type Summary = {
  files: number;
  parseFailures: number;
  lines: number;
  bodies: number;
  candidates: number;
  blockers: Counts;
  features: Record<string, { seen: number; candidates: number }>;
};
export const summary = (): Summary => ({
  files: 0,
  parseFailures: 0,
  lines: 0,
  bodies: 0,
  candidates: 0,
  blockers: {},
  features: {},
});
function count(out: Counts, key: string) {
  out[key] = (out[key] ?? 0) + 1;
}
export const sourceName = (p: string) => /\.[cm]?[jt]sx?$/i.test(p) && !/\.d\.[cm]?ts$/i.test(p);
export function excluded(p: string) {
  return (
    /\.min\.[cm]?jsx?$/i.test(p) ||
    /(^|\/)(?:__tests__|__snapshots__|__mocks__|__fixtures__|fixtures?|tests?|testing|e2e|benchmarks?|bench|mocks?|playground|stories|samples?|examples?|node_modules|vendor|compiled|dist|coverage|out|\.git|\.cache|\.tools)(?:\/|$)/i.test(
      p,
    ) ||
    /(?:^|[./-])(?:test|spec|stories|bench|benchmark|e2e)(?:\.|$)/i.test(p)
  );
}
function label(message: string) {
  if (/Expected number, boolean|Unsupported parameter type|Unsupported type|Parameter type/.test(message))
    return "parameter-type";
  if (/Unsupported property/.test(message)) return "expression/property";
  if (/Expected string|Expected like numeric|Cannot infer the type|Expected bigint/.test(message))
    return "operand-type";
  if (/Assignment requires|Unsupported assignment/.test(message)) return "assignment";
  if (/Shadowed helper|helper expansion|Helper argument/.test(message)) return "helper";
  if (/loop|branch continuations/i.test(message)) return "expansion-limit";
  if (/decorated/i.test(message)) return "async-generator-decorator";
  if (/parameter|identifier/i.test(message)) return "parameter-shape";
  if (/synchronous/.test(message)) return "async-generator-decorator";
  if (/generic/.test(message)) return "generic-or-reserved";
  if (/Expected a fresh|Nested declarations|Branch-local/.test(message)) return "local-declaration";
  if (
    /Unsupported free|Supply --include|Shadowed|relative value|Unbound|numeric import|exported numeric/.test(
      message,
    )
  )
    return "nonlocal";
  if (/return/i.test(message)) return "return-shape";
  if (/number|boolean|Mixed branch|Strict equality|sort/i.test(message)) return "operand-type";
  if (/unsupported statement /i.test(message)) return "statement/" + message.split(" ")[2];
  if (/Unsupported \w+ near/i.test(message)) return "expression/" + message.split(" ")[1];
  if (/attach contracts/i.test(message)) return "declaration-form";
  return "other-unsupported";
}
function target(n: ts.FunctionLikeDeclaration): Target | undefined {
  if (ts.isFunctionDeclaration(n) && n.name) return n;
  if (ts.isMethodDeclaration(n) && ts.isClassDeclaration(n.parent) && n.parent.name) return n;
  if (
    (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) &&
    ts.isVariableDeclaration(n.parent) &&
    n.parent.initializer === n &&
    ts.isVariableDeclarationList(n.parent.parent) &&
    ts.isVariableStatement(n.parent.parent.parent)
  )
    return n.parent.parent.parent;
  return undefined;
}
function fileScope(n: ts.Node): boolean {
  let p = n.parent;
  if (ts.isClassDeclaration(p)) p = p.parent;
  while (ts.isModuleBlock(p) && ts.isModuleDeclaration(p.parent) && ts.isIdentifier(p.parent.name))
    p = p.parent.parent;
  return ts.isSourceFile(p);
}
function feature(n: ts.Node, s: Set<string>) {
  const K = ts.SyntaxKind;
  if (ts.isPostfixUnaryExpression(n) || ts.isPrefixUnaryExpression(n)) {
    if (n.operator === K.PlusPlusToken || n.operator === K.MinusMinusToken) s.add("assignment");
    if (n.operator === K.TildeToken) s.add("bitwise");
  }
  if (ts.isVariableDeclarationList(n) && n.flags & ts.NodeFlags.Using) s.add("using");
  if (ts.isTemplateExpression(n)) s.add("template");
  if (ts.isRegularExpressionLiteral(n)) s.add("regexp");
  if (ts.isTypeOfExpression(n)) s.add("typeof");
  if (ts.isBreakStatement(n) || ts.isContinueStatement(n)) s.add("break-continue");
  if (ts.isSpreadAssignment(n) || ts.isSpreadElement(n)) s.add("spread");
  if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) s.add("direct-call");
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === K.InstanceOfKeyword) s.add("instanceof");
  switch (n.kind) {
    case K.AwaitExpression:
    case K.AsyncKeyword:
      s.add("async");
      break;
    case K.YieldExpression:
      s.add("generator");
      break;
    case K.AsExpression:
    case K.TypeAssertionExpression:
    case K.SatisfiesExpression:
    case K.NonNullExpression:
      s.add("type-erasure");
      break;
    case K.ForStatement:
    case K.ForOfStatement:
    case K.ForInStatement:
    case K.DoStatement:
    case K.WhileStatement:
      s.add("loop");
      break;
    case K.IfStatement:
    case K.ConditionalExpression:
      s.add("branch");
      break;
    case K.SwitchStatement:
      s.add("switch");
      break;
    case K.ThrowStatement:
      s.add("throw");
      break;
    case K.TryStatement:
      s.add("try");
      break;
    case K.ThisKeyword:
      s.add("this");
      break;
    case K.Decorator:
      s.add("decorator");
      break;
    case K.PropertyAccessExpression:
      s.add("property");
      break;
    case K.ElementAccessExpression:
      s.add("index");
      break;
    case K.ArrayLiteralExpression:
    case K.ArrayType:
      s.add("array");
      break;
    case K.ObjectLiteralExpression:
    case K.TypeLiteral:
      s.add("object");
      break;
    case K.ObjectBindingPattern:
    case K.ArrayBindingPattern:
      s.add("destructuring");
      break;
    case K.TupleType:
      s.add("tuple");
      break;
    case K.UnionType:
      s.add("union");
      break;
    case K.BigIntLiteral:
    case K.BigIntKeyword:
      s.add("bigint");
      break;
    case K.StringKeyword:
    case K.StringLiteral:
    case K.NoSubstitutionTemplateLiteral:
    case K.TemplateExpression:
      s.add("string");
      break;
    case K.QuestionDotToken:
    case K.QuestionQuestionToken:
      s.add("nullish");
      break;
    case K.CallExpression:
      s.add("call");
      break;
    case K.NewExpression:
      s.add("new");
      break;
    case K.JsxElement:
    case K.JsxSelfClosingElement:
    case K.JsxFragment:
      s.add("JSX");
      break;
    case K.PlusPlusToken:
    case K.MinusMinusToken:
      s.add("assignment");
      break;
    case K.AmpersandToken:
    case K.BarToken:
    case K.CaretToken:
    case K.LessThanLessThanToken:
    case K.GreaterThanGreaterThanToken:
    case K.GreaterThanGreaterThanGreaterThanToken:
    case K.TildeToken:
      s.add("bitwise");
      break;
  }
  if (
    ts.isBinaryExpression(n) &&
    n.operatorToken.kind >= K.FirstAssignment &&
    n.operatorToken.kind <= K.LastAssignment
  )
    s.add("assignment");
}
export function scanText(
  file: string,
  text: string,
  totals: Summary,
  options: ParseOptions = {},
  assess: Assessor = assessBody,
) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const errors = (sf as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics;
  const rows: BodyRow[] = [];
  totals.files++;
  totals.lines += sf.getLineStarts().length - Number(text.endsWith("\n") || !text.length);
  if (errors.length) {
    totals.parseFailures++;
    return { rows, error: ts.flattenDiagnosticMessageText(errors[0].messageText, " ") };
  }
  function walk(n: ts.Node, owner?: Set<string>) {
    if (ts.isFunctionLike(n) && "body" in n && n.body) {
      const features = new Set<string>();
      if (n.typeParameters?.length) features.add("generic");
      if (n.parameters.some((p) => p.initializer)) features.add("default");
      if (n.parameters.some((p) => p.questionToken)) features.add("optional");
      if (n.parameters.some((p) => p.dotDotDotToken)) features.add("rest");
      if (n.asteriskToken) features.add("generator");
      if (ts.isArrowFunction(n)) features.add("arrow");
      if (ts.isMethodDeclaration(n)) features.add("method");
      if (ts.isConstructorDeclaration(n)) features.add("class-constructor");
      if (ts.isGetAccessor(n) || ts.isSetAccessor(n)) features.add("accessor");
      if (owner) features.add("nested");
      if (owner) owner.add("nested-function");
      const historical = assess !== assessBody;
      const entry = historical ? target(n) : targetOf(n);
      const pos = sf.getLineAndCharacterOfPosition(n.getStart(sf));
      const candidate: BodyRow = {
        line: pos.line + 1,
        column: pos.character + 1,
        name:
          n.name?.getText(sf).slice(0, 100) ??
          (ts.isVariableDeclaration(n.parent) ? n.parent.name.getText(sf).slice(0, 100) : "<anonymous>"),
        kind: ts.SyntaxKind[n.kind],
        reason: "",
        features: [],
      };
      if (!entry) candidate.reason = "declaration/" + ts.SyntaxKind[n.kind];
      else if (historical && !fileScope(entry)) candidate.reason = "nested";
      else {
        try {
          candidate.sort = assess(sf, entry, options);
        } catch (e) {
          if (!(e instanceof Error) || e.constructor !== Error) throw e;
          candidate.reason = label(e.message);
        }
      }
      totals.bodies++;
      if (candidate.reason) count(totals.blockers, candidate.reason);
      else {
        requireThat(candidate.sort, "Missing candidate sort");
        totals.candidates++;
      }
      rows.push(candidate);
      ts.forEachChild(n, (c) => walk(c, features));
      candidate.features = [...features].sort();
      for (const f of features) {
        const row = (totals.features[f] ??= { seen: 0, candidates: 0 });
        row.seen++;
        if (!candidate.reason) row.candidates++;
      }
    } else {
      if (owner) feature(n, owner);
      ts.forEachChild(n, (c) => walk(c, owner));
    }
  }
  walk(sf);
  return { rows, error: undefined };
}
export function implementationFiles(paths: string[]) {
  const files: string[] = [];
  const visited = new Set<string>();
  function visit(file: string, base: string, explicit = false) {
    const st = lstatSync(file);
    if (st.isSymbolicLink()) {
      requireThat(!explicit, "Pass a real path instead of a symlink");
      return;
    }
    if (!explicit && excluded(base.replaceAll("\\", "/"))) return;
    if (st.isDirectory()) {
      for (const name of readdirSync(file).sort()) visit(join(file, name), join(base, name));
    } else if (st.isFile() && sourceName(file) && !visited.has(resolve(file))) {
      visited.add(resolve(file));
      files.push(file);
    } else if (explicit && !sourceName(file)) throw Error("Unsupported input " + file);
  }
  for (const p of paths) visit(p, "", true);
  requireThat(files.length > 0, "No implementation files found");
  return files;
}
export function scanPaths(paths: string[], options: ParseOptions = {}, detail = false) {
  const totals = summary();
  const failures: { file: string; error: string }[] = [];
  const functions: (BodyRow & { file: string })[] = [];
  for (const file of implementationFiles(paths)) {
    const { rows, error } = scanText(file, readFileSync(file, "utf8"), totals, options);
    if (error) failures.push({ file, error });
    if (detail) for (const row of rows) functions.push({ file, ...row });
  }
  return { mode: "inventory", ...totals, failures, ...(detail ? { functions } : {}) };
}
