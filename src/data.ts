import ts from "ts-parser";
import { structured, member, at } from "./aggregate.ts";
import { choose, expr, lit, requireThat, truth, kinds, type Expr, type Parameter } from "./ir.ts";
import { and, equality, isIndex, not, tag, restrict, type Env } from "./values.ts";
import { constant, input, typeOptions, type Option } from "./types.ts";

export type DataKind = "dense" | "plainData";
type Field = { value: Expr; active?: Expr; name: string; index?: Expr };
type Schema = {
  name: string;
  root: Expr;
  fields: Map<string, Field>;
  length?: Expr;
  element?: Option[];
  tuple?: number;
};
type Aliases = Map<string, ts.TypeNode | undefined>;
const K = ts.SyntaxKind;
export const markerPattern = /^(plainData|dense)\s*\(\s*([a-zA-Z_$][\w$]*)\s*\)$/;
export function dataMarkers(tags: { name: string; text: string }[]) {
  const result = new Map<string, DataKind>();
  for (const t of tags)
    if (t.name === "requires") {
      const m = t.text.match(markerPattern);
      if (m) {
        requireThat(!result.has(m[2]), "Duplicate data assumption on " + m[2]);
        result.set(m[2], m[1] as DataKind);
      }
    }
  return result;
}
// Model fields only under an explicit caller contract. Merely having a
// TypeScript interface never licenses an effect-free property read.
export class DataInputs {
  readonly fields: Parameter[] = [];
  readonly projections: { field: number; index: Expr }[] = [];
  private readonly schemas = new Map<number, Schema>();
  constructor(
    private readonly offset: number,
    private readonly assumptions: Expr[],
    private readonly aliases: Aliases,
    private readonly generics: Aliases,
    private readonly interfaces: Map<string, ts.InterfaceDeclaration>,
  ) {}
  private fresh(name: string, domain: Option[]) {
    requireThat(this.fields.length < 256, "Too many input projections");
    const { parameter, effective } = input(name, this.offset + this.fields.length, domain, this.assumptions);
    this.fields.push(parameter);
    return effective;
  }
  private add(s: Schema, key: string, name: string, domain: Option[], active?: Expr) {
    const value = this.fresh(name, domain);
    const field: Field = { value, active, name };
    s.fields.set(key, field);
    return field;
  }
  private options(node: ts.TypeNode, generic = false) {
    // Optional members get an explicit undefined alternative at the use site.
    const options = typeOptions(node, generic ? this.generics : new Map(), this.aliases);
    // Type parameters and unrecognized nested types stay opaque. Reading an
    // element never grants permission to traverse a nested object.
    return options;
  }
  register(kind: DataKind, type: ts.TypeNode | undefined, root: Expr, name: string, env: Env) {
    requireThat(
      type && root.op === "arg" && root.sort === "unknown",
      "Data inputs need explicit structural types",
    );
    const s: Schema = { name, root, fields: new Map() };
    this.schemas.set(root.value!, s);
    let node: ts.TypeNode | ts.InterfaceDeclaration = type;
    // A method type parameter may shadow the class type parameter in a
    // field's declaration. Never interpret members of 'this' in method scope.
    let direct = name !== "this";
    for (let i = 0; i < 12; i++) {
      if (
        ts.isParenthesizedTypeNode(node) ||
        (ts.isTypeOperatorNode(node) && node.operator === K.ReadonlyKeyword)
      ) {
        node = node.type;
        continue;
      }
      if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && !node.typeArguments) {
        const key: string = node.typeName.text;
        const resolved: ts.TypeNode | ts.InterfaceDeclaration | undefined =
          direct && this.generics.has(key)
            ? this.generics.get(key)
            : (this.aliases.get(key) ?? this.interfaces.get(key));
        requireThat(resolved, "Unresolved data type " + key);
        node = resolved;
        direct = false;
        continue;
      }
      break;
    }
    if (kind === "plainData") {
      requireThat(
        ts.isTypeLiteralNode(node) || (ts.isInterfaceDeclaration(node) && !node.heritageClauses),
        "Expected a plain record type without inheritance for " + name,
      );
      for (const m of node.members) {
        requireThat(
          ts.isPropertySignature(m) && m.type && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)),
          "Plain data supports named property signatures only",
        );
        const key = m.name.text;
        requireThat(/^[a-zA-Z_$][\w$]*$/.test(key) && !s.fields.has(key), "Ambiguous field " + key);
        const domain = this.options(m.type, direct);
        if (m.questionToken) domain.push({ kind: "undefined" });
        const f = this.add(s, key, name + "." + key, domain);
        env.set(":" + f.name, f.value);
      }
      return;
    }
    if (ts.isTupleTypeNode(node)) {
      s.length = lit(node.elements.length);
      s.tuple = node.elements.length;
      for (const [i, part] of node.elements.entries()) {
        requireThat(
          !ts.isOptionalTypeNode(part) &&
            !ts.isRestTypeNode(part) &&
            !(ts.isNamedTupleMember(part) && (part.questionToken || part.dotDotDotToken)),
          "Use a fixed-length tuple without optional or rest elements",
        );
        const value = ts.isNamedTupleMember(part) ? part.type : part;
        const f = this.add(s, String(i), name + "[" + i + "]", this.options(value, direct));
        env.set(":" + f.name, f.value);
      }
    } else {
      requireThat(ts.isArrayTypeNode(node), "Use T[] or readonly T[] for a dense array");
      s.element = this.options(node.elementType, direct);
      s.length = this.fresh(name + ".length", [{ kind: "number" }]);
      this.assumptions.push(expr("u32", "boolean", s.length), not(equality("is", s.length, lit(-0))));
    }
  }
  private schema(base: Expr) {
    if (base.op === "arg") return this.schemas.get(base.value!);
  }
  has(base: Expr) {
    return !!this.schema(base) || structured(base);
  }
  iterable(base: Expr): boolean {
    return (
      base.op === "newArray" ||
      !!this.schema(base)?.length ||
      (base.op === "if" && this.iterable(base.args[1]) && this.iterable(base.args[2]))
    );
  }
  property(base: Expr, key: string, env: Env) {
    if (structured(base)) return member(base, key);
    const s = this.schema(base);
    requireThat(s, "Expected an explicit plainData or dense argument");
    if (key === "length" && s.length) return s.length;
    requireThat(!s.length, "Use a checked array index for dense data");
    const f = s.fields.get(key);
    requireThat(f, "Undeclared data property " + key);
    return env.get(":" + f.name) ?? f.value;
  }
  private item(s: Schema, i: number) {
    const key = String(i);
    const old = s.fields.get(key);
    if (old) return old;
    requireThat(s.element && s.length, "Tuple index out of range");
    return this.add(s, key, s.name + "[" + i + "]", s.element, expr("<", "boolean", lit(i), s.length));
  }
  private symbolic(s: Schema, index: Expr, env: Env, access: (condition: Expr) => void) {
    requireThat(s.length && index.sort === "number", "Expected a numeric index into dense data");
    const active = and(expr("u32", "boolean", index), expr("<", "boolean", index, s.length));
    access(active);
    // Fixed tuples can have different element types. Select exactly one
    // member under the separately proved index obligation.
    if (s.tuple !== undefined) {
      requireThat(s.tuple > 0, "Cannot index an empty tuple");
      let item = this.item(s, 0);
      let value = env.get(":" + item.name) ?? item.value;
      for (let i = 1; i < s.tuple; i++) {
        item = this.item(s, i);
        value = choose(equality("===", index, lit(i)), env.get(":" + item.name) ?? item.value, value);
      }
      return value;
    }
    requireThat(s.element, "Missing element type");
    for (const f of s.fields.values()) if (f.index === index) return f.value;
    const field = this.fields.length;
    const id = "?" + field;
    const f = this.add(s, id, s.name + "[" + id + "]", s.element, active);
    f.index = index;
    this.projections.push({ field: this.offset + field, index });
    return f.value;
  }
  element(base: Expr, index: Expr, env: Env, access: (condition: Expr) => void) {
    if (structured(base)) return at(base, index);
    const s = this.schema(base);
    if (s?.length && !isIndex(index)) return this.symbolic(s, index, env, access);
    requireThat(
      s?.length && isIndex(index) && index.value! < 0xffffffff,
      "Indexing requires dense data and a concrete nonnegative array index",
    );
    const field = this.item(s, index.value!);
    if (field.active) access(field.active);
    return env.get(":" + field.name) ?? field.value;
  }
  length(base: Expr) {
    if (base.op === "newArray") return { length: lit(base.args.length), tuple: base.args.length };
    const s = this.schema(base);
    requireThat(s?.length, "Iteration requires dense data");
    return { length: s.length, tuple: s.tuple };
  }
  // Derive alias-consistency constraints for every observed common key. For
  // arrays compare only present elements. There is no out-of-range value.
  finish() {
    const all = [...this.schemas.values()];
    const keys = new Set<string>(["0"]);
    for (const s of all) if (s.length) for (const [key, field] of s.fields) if (!field.index) keys.add(key);
    for (const s of all) if (s.element && all.length > 1) for (const key of keys) this.item(s, Number(key));
    if (this.projections.length) {
      // Read consistency for symbolic and literal indexes, within one array
      // and across aliases. The index uses === so -0 denotes slot 0. Values
      // use Object.is so NaN and the signs of zero are preserved.
      const slots = all.flatMap((s) =>
        s.length ? [...s.fields].map(([key, f]) => ({ s, f, index: f.index ?? lit(Number(key)) })) : [],
      );
      let budget = 8192;
      for (const [i, a] of slots.entries())
        for (const b of slots.slice(i + 1)) {
          if (!a.f.index && !b.f.index) continue;
          requireThat(--budget >= 0, "Too many symbolic array comparisons");
          let same = equality("===", a.index, b.index);
          if (a.s !== b.s) same = and(same, equality("===", a.s.root, b.s.root));
          if (a.f.active) same = and(same, a.f.active);
          if (b.f.active) same = and(same, b.f.active);
          this.assumptions.push(choose(same, equality("is", a.f.value, b.f.value), truth(true)));
        }
    }
    for (const [i, a] of all.entries())
      for (const b of all.slice(i + 1)) {
        if (!!a.length !== !!b.length) continue;
        const same = equality("===", a.root, b.root);
        const equal = (x: Expr, y: Expr, when?: Expr) => {
          const eq = equality("is", x, y);
          this.assumptions.push(choose(same, when ? choose(when, eq, truth(true)) : eq, truth(true)));
        };
        if (a.length && b.length) equal(a.length, b.length);
        for (const [key, f] of a.fields) {
          const g = b.fields.get(key);
          if (g) equal(f.value, g.value, f.active ?? g.active);
        }
      }
  }
}
// A method can use a receiver only under plainData(this). Accessors, auto-
// accessors, computed keys, private slots, inherited and decorated fields
// are not ordinary typed data members.
export function receiverType(n: ts.Node) {
  const cls = n.parent;
  requireThat(
    (ts.isMethodDeclaration(n) || ts.isGetAccessor(n)) &&
      ts.isClassLike(cls) &&
      !n.modifiers?.some((x) => x.kind === K.StaticKeyword),
    "Use plainData(this) on an instance method or getter",
  );
  const members: ts.PropertySignature[] = [];
  function field(m: ts.PropertyDeclaration | ts.ParameterDeclaration) {
    if (
      !ts.isIdentifier(m.name) ||
      !m.type ||
      ts.getDecorators(m)?.length ||
      m.modifiers?.some((x) =>
        [K.StaticKeyword, K.AccessorKeyword, K.DeclareKeyword, K.AbstractKeyword].includes(x.kind),
      )
    )
      return;
    members.push(ts.factory.createPropertySignature(undefined, m.name, m.questionToken, m.type));
  }
  for (const m of cls.members) {
    if (ts.isPropertyDeclaration(m)) field(m);
    if (ts.isConstructorDeclaration(m))
      for (const p of m.parameters) if (ts.isParameterPropertyDeclaration(p, m)) field(p);
  }
  return ts.factory.createTypeLiteralNode(members);
}
export function bindPattern(
  pattern: ts.BindingPattern,
  base: Expr,
  env: Env,
  data: DataInputs,
  nameOf: (name: ts.Node) => string,
  access: (x: Expr) => void,
) {
  // Even empty bindings have observable semantics. {} requires a non-nullish
  // value and [] performs GetIterator and IteratorClose, also for holes.
  if (ts.isArrayBindingPattern(pattern))
    requireThat(data.iterable(base), "Array bindings require a fresh or explicitly dense array");
  else requireThat(data.has(base), "Object bindings require a fresh or explicitly modeled data value");
  for (const [i, part] of pattern.elements.entries()) {
    if (ts.isOmittedExpression(part)) continue;
    requireThat(
      !part.dotDotDotToken && ts.isIdentifier(part.name),
      "Nested or rest bindings are unsupported",
    );
    const name = nameOf(part.name);
    requireThat(!env.has(name), "Duplicate binding " + name);
    let v = ts.isObjectBindingPattern(pattern)
      ? data.property(base, part.propertyName ? nameOf(part.propertyName) : name, env)
      : data.element(base, lit(i), env, access);
    if (part.initializer) {
      const init = constant(part.initializer);
      requireThat(init, "Binding defaults must be literals");
      v = choose(tag(v, ["undefined"]), init, withoutUndefined(v));
    }
    env.set(name, v);
  }
}
function withoutUndefined(e: Expr) {
  return restrict(
    e,
    kinds.filter((k) => k !== "undefined"),
  );
}
