import ts from "ts-parser";
import { readFileSync } from "node:fs";
import { implementationFiles } from "./scan.ts";
import { fromSignature, source, targetOf, hash, type ParseOptions } from "./parse.ts";
import { requireThat, type Definition } from "./ir.ts";
import { type Query } from "./smt.ts";
import { obligations } from "./obligations.ts";
import { counterexample } from "./provers.ts";

const K = ts.SyntaxKind;
const primitive = new Map<ts.SyntaxKind, string>([
  [K.NumberKeyword, "number"],
  [K.BooleanKeyword, "boolean"],
  [K.StringKeyword, "string"],
  [K.BigIntKeyword, "bigint"],
  [K.SymbolKeyword, "symbol"],
  [K.UndefinedKeyword, "undefined"],
]);
// An unresolved alias widens to all values in the contract checker. That is
// sound for proofs, but could create misleading counterexamples to a public
// signature. Report counterexamples only for explicit, modeled input domains.
function simple(t: ts.TypeNode, input: boolean): boolean {
  if (input && (t.kind === K.AnyKeyword || t.kind === K.UnknownKeyword)) return true;
  if (ts.isParenthesizedTypeNode(t)) return simple(t.type, input);
  if (ts.isUnionTypeNode(t)) return t.types.every((p) => simple(p, input));
  return primitive.has(t.kind) || t.kind === K.ObjectKeyword || ts.isLiteralTypeNode(t);
}
export function describes(t: ts.TypeNode, key: string): string {
  if (ts.isParenthesizedTypeNode(t)) return describes(t.type, key);
  if (ts.isUnionTypeNode(t)) return "(" + t.types.map((p) => describes(p, key)).join(" || ") + ")";
  if (t.kind === K.ObjectKeyword)
    return "((" + key + " !== null && typeof " + key + " === 'object') || typeof " + key + " === 'function')";
  if (ts.isLiteralTypeNode(t)) {
    const n = t.literal;
    const text = ts.isStringLiteralLike(n) ? JSON.stringify(n.text) : n.getText();
    return key + " === " + text;
  }
  const name = primitive.get(t.kind);
  requireThat(name, "Unsupported target type");
  return "typeof " + key + " === '" + name + "'";
}
type Label = "result" | "whenTrue" | "whenFalse";
type Status = "verified" | "refuted" | "unsupported" | "empty" | "inconclusive";
type Test = {
  label: string;
  kind: Query["kind"];
  verdict: "sat" | "unsat";
  sha256: string;
  model?: Record<string, string>;
};
export type SignatureReport = {
  file: string;
  line: number;
  column: number;
  name: string;
  kind: "predicate" | "return";
  annotation: string;
  status: Status;
  reason?: string;
  widened?: boolean;
  checks?: Test[];
  claims?: { [key: string]: string };
};
type Settings = ParseOptions & { predicatesOnly?: boolean };
export function properties(fn: ts.FunctionLikeDeclaration) {
  const t = fn.type;
  requireThat(t, "Missing explicit return type");
  const claims = new Map<Label, string>();
  if (ts.isTypePredicateNode(t)) {
    requireThat(
      !t.assertsModifier && t.type && ts.isIdentifier(t.parameterName),
      "Assertion signatures and receiver predicates are not modeled",
    );
    const name = t.parameterName.text;
    const p = fn.parameters.find((x) => ts.isIdentifier(x.name) && x.name.text === name);
    requireThat(
      p && !p.initializer && !p.dotDotDotToken && /^[a-zA-Z_$][\w$]*$/.test(name),
      "Expected one named, non-defaulted guard parameter",
    );
    requireThat(simple(t.type, false), "Target is not a primitive, object, literal or union of these");
    const fact = describes(t.type, name);
    claims.set("result", "typeof result === 'boolean'");
    claims.set("whenTrue", "!result || (" + fact + ")");
    claims.set("whenFalse", "!!result || !(" + fact + ")");
  } else {
    requireThat(simple(t, false), "Return is not a primitive, object, literal or union of these");
    claims.set("result", describes(t, "result"));
  }
  return claims;
}
export function checkSignature(
  sf: ts.SourceFile,
  fn: ts.FunctionLikeDeclaration,
  options: Settings = {},
  emit?: (q: Query, d: Definition) => void,
): SignatureReport {
  const t = fn.type;
  requireThat(t && fn.body, "A signature check needs an explicit return type and implementation");
  const pos = sf.getLineAndCharacterOfPosition(fn.getStart(sf));
  const result: SignatureReport = {
    file: sf.fileName,
    line: pos.line + 1,
    column: pos.character + 1,
    name:
      fn.name?.getText(sf) ??
      (ts.isVariableDeclaration(fn.parent) ? fn.parent.name.getText(sf) : "<anonymous>"),
    kind: ts.isTypePredicateNode(t) ? "predicate" : "return",
    annotation: t.getText(sf),
    status: "unsupported",
  };
  let d: Definition;
  let claims: Map<Label, string>;
  try {
    claims = properties(fn);
    const target = targetOf(fn);
    requireThat(target, "Unsupported target declaration");
    d = fromSignature(sf, target, [...claims.values()], options);
  } catch (e) {
    if (!(e instanceof Error) || e.constructor !== Error) throw e;
    return { ...result, reason: e.message };
  }
  // Opaque and contextual inputs widen the possible values. A successful
  // proof covers the wider domain. A witness may be impossible for the real
  // caller, so it must not be presented as a type mismatch.
  if (fn.parameters.some((p) => !p.type || !simple(p.type, true))) result.widened = true;
  result.claims = Object.fromEntries(claims);
  result.status = "verified";
  result.checks = [];
  const labels = [...claims.keys()];
  let i = 0;
  try {
    const { all, decide } = obligations(d);
    for (const index of all.keys()) {
      const { q, verdict } = decide(index);
      const label = q.kind === "ensures" ? labels[i++] : q.kind;
      const step: Test = { label, kind: q.kind, verdict, sha256: hash(q.smt) };
      result.checks.push(step);
      emit?.(q, d);
      if (verdict === q.expect) continue;
      if (q.kind === "domain") {
        result.status = "empty";
        result.reason = "No admissible caller in the declared domain";
        break;
      }
      if (result.widened) {
        result.status = "unsupported";
        result.reason = "A possible violation needs contextual or imported input types";
        break;
      }
      result.status = "refuted";
      step.model = counterexample(d, q);
      // There is no valid result to narrow if the function can throw or
      // diverge, or if a predicate can return a non-boolean. Once totality
      // and boolean return hold, always check both directions independently.
      if (q.kind !== "ensures" || label === "result") break;
    }
  } catch (e) {
    result.status = "inconclusive";
    result.reason = (e as Error).message.slice(0, 240);
  }
  return result;
}
export function signatures(paths: string[], options: Settings = {}) {
  const records: SignatureReport[] = [],
    failures: { file: string; error: string }[] = [];
  const files = implementationFiles(paths);
  let bodies = 0;
  for (const file of files) {
    let sf: ts.SourceFile;
    try {
      sf = source(file, readFileSync(file, "utf8"));
    } catch (e) {
      failures.push({ file, error: (e as Error).message });
      continue;
    }
    function visit(n: ts.Node) {
      if (ts.isFunctionLike(n) && "body" in n && n.body) {
        bodies++;
        if (n.type && (!options.predicatesOnly || ts.isTypePredicateNode(n.type)))
          records.push(checkSignature(sf, n, options));
      }
      ts.forEachChild(n, visit);
    }
    visit(sf);
  }
  const counts = { verified: 0, refuted: 0, unsupported: 0, empty: 0, inconclusive: 0 };
  for (const r of records) counts[r.status]++;
  return {
    mode: options.predicatesOnly ? "guards" : "signatures",
    files: files.length,
    bodies,
    signatures: records.length,
    ...counts,
    failures,
    records,
  };
}
