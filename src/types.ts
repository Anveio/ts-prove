import ts from "ts-parser";
import {
  choose,
  expr,
  kinds,
  requireThat,
  truth,
  lit,
  type Expr,
  type Sort,
  type Kind,
  type Parameter,
} from "./ir.ts";
import { stringValue, integer, nullValue, missing, tag, equality, restrict } from "./values.ts";
const K = ts.SyntaxKind;
export type Option = { kind: Kind; value?: Expr };
type Generic = Map<string, ts.TypeNode | undefined>;
export function constant(n: ts.Expression): Expr | undefined {
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return stringValue(n.text);
  if (ts.isNumericLiteral(n)) {
    requireThat(!/^0[0-9]/.test(n.getText()), "Legacy octal is ambiguous");
    return lit(Number(n.text));
  }
  if (ts.isBigIntLiteral(n)) return integer(BigInt(n.text.slice(0, -1)));
  if (n.kind === K.TrueKeyword || n.kind === K.FalseKeyword) return truth(n.kind === K.TrueKeyword);
  if (n.kind === K.NullKeyword) return nullValue();
  if (ts.isPrefixUnaryExpression(n) && n.operator === K.MinusToken) {
    const operand = constant(n.operand);
    if (operand?.op === "literal") return lit(-operand.value!);
    if (operand?.op === "bigint") return integer(-BigInt(operand.text!));
  }
  return undefined;
}
const domain = (values: Kind[]): Option[] => values.map((kind) => ({ kind }));
export function typeOptions(
  type: ts.TypeNode | undefined,
  generics: Generic,
  aliases: Generic,
  depth = 0,
): Option[] {
  requireThat(depth < 16, "Cyclic or deeply nested type");
  if (!type || type.kind === K.AnyKeyword || type.kind === K.UnknownKeyword) return domain(kinds);
  if (type.kind === K.NumberKeyword) return domain(["number"]);
  if (type.kind === K.BooleanKeyword) return domain(["boolean"]);
  if (type.kind === K.StringKeyword) return domain(["string"]);
  if (type.kind === K.BigIntKeyword) return domain(["bigint"]);
  if (type.kind === K.UndefinedKeyword) return domain(["undefined"]);
  if (type.kind === K.SymbolKeyword) return domain(["symbol"]);
  if (type.kind === K.ObjectKeyword) return domain(["object", "function", "array"]);
  const recur = (child: ts.TypeNode | undefined) => typeOptions(child, generics, aliases, depth + 1);
  if (ts.isParenthesizedTypeNode(type)) return recur(type.type);
  if (ts.isUnionTypeNode(type)) return type.types.flatMap(recur);
  if (ts.isLiteralTypeNode(type)) {
    const value = constant(type.literal);
    if (value && value.sort !== "unknown") return [{ kind: value.sort, value }];
  }
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !type.typeArguments) {
    const name = type.typeName.text;
    if (generics.has(name)) return recur(generics.get(name));
    if (aliases.has(name)) return typeOptions(aliases.get(name), new Map(), aliases, depth + 1);
  }
  // Structural types, e.g. T imported from another module, can be used as
  // opaque values. Widen to all JS values, never project a field or assume a tag.
  return domain(kinds);
}
export function input(
  name: string,
  index: number,
  options: Option[],
  assumptions: Expr[],
  defaultValue?: Expr,
) {
  const allowed = [...new Set(options.map((o) => o.kind))];
  requireThat(allowed.length, "Empty parameter type");
  const sort =
    allowed.length === 1 &&
    ["number", "string", "boolean", "bigint", "null", "undefined"].includes(allowed[0])
      ? (allowed[0] as Sort)
      : "unknown";
  const parameter: Parameter = {
    name,
    sort,
    ...(sort === "unknown" && allowed.length < kinds.length ? { kinds: allowed } : {}),
  };
  const value: Expr = { ...expr("arg", sort), value: index, kinds: parameter.kinds };
  if (options.some((o) => o.value)) {
    const tests = options.map((o) => (o.value ? equality("===", value, o.value) : tag(value, [o.kind])));
    assumptions.push(tests.reduce((a, b) => expr("||", "boolean", a, b)));
  }
  const effective = defaultValue ? coalesceDefault(value, defaultValue) : value;
  return { parameter, effective };
}
function coalesceDefault(x: Expr, init: Expr) {
  // A parameter initializer is evaluated only for undefined, never for null.
  const rest = restrict(
    x,
    kinds.filter((k) => k !== "undefined"),
  );
  const condition = tag(x, ["undefined"]);
  return choose(condition, init, rest);
}
