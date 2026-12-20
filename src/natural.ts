import { raiseWitness } from "./witness.ts";
import { indexWidth, requireThat, terms, type Definition, type Expr } from "./ir.ts";

// This backend covers a common exact subset of JS, AnTT naturals and
// Rattle unsigned integers. Every operation has a representability obligation.
// Subtraction additionally needs a lower bound before Nat subtraction can be used.
type Value = { text: string; bounds: string[] };
type Test = { lhs: Value; rhs: Value; op: "<" | "≤" | "≡" };
type Tree = { leaf: Value } | { test: Test; yes: Tree; no: Tree };
const leaf = (text: string, bounds: string[] = []): Tree => ({ leaf: { text, bounds } });
function flat(t: Tree, f: (x: Value) => Tree): Tree {
  if ("leaf" in t) return f(t.leaf);
  return { test: t.test, yes: flat(t.yes, f), no: flat(t.no, f) };
}
function negate(t: Test): Test {
  requireThat(t.op !== "≡", "Only order comparisons can branch in a native proof");
  return { lhs: t.rhs, rhs: t.lhs, op: t.op === "<" ? "≤" : "<" };
}
const prop = (t: Test) => [t.lhs.text, t.op, t.rhs.text].join(" ");
function executable(t: Tree): string {
  if ("leaf" in t) return t.leaf.text;
  return (
    "if " +
    prop(t.test).replace("≤", "<=") +
    " { " +
    executable(t.yes) +
    " } else { " +
    executable(t.no) +
    " }"
  );
}
const tuple = (p: string[]) => [...new Set(p)].map((x) => "(" + x + ")").join(" × ");
export const header = [
  "from Prim.Native.Nat use ℕ, ◌+◌, ◌-◌, ◌*◌, ◌<◌, ◌≤◌",
  "infix 4 ◌≡◌",
  "abbrev ◌≡◌ : ℕ → ℕ → Type 0",
  "a ≡ b = Path ℕ a b",
  "",
].join("\n");

export type Native = { proof: string; rattle: string; call: string; paths: number; width: 32 | 53 };
export function lower(d: Definition, id = 0): Native {
  const width = indexWidth(d);
  requireThat(width, "Use u32 or index53 on every numeric argument for the Rattle backend");
  requireThat(
    d.body.sort === "number" && d.returns.op === "true" && (!d.bounded || d.bounded.op === "true"),
    "Native proofs require numeric, total returns",
  );
  const limit = 2 ** width - 1,
    max = String(limit),
    ty = width === 32 ? "u32" : "u64";
  const names = d.params.map((_, i) => "x" + i);
  let budget = 4000;
  function simple(e: Expr, result?: Value) {
    const t = number(e, result);
    requireThat("leaf" in t, "Conditional operands in a native predicate are unsupported");
    return t.leaf;
  }
  function compare(e: Expr, result?: Value): Test {
    if (e.op === "!") return negate(compare(e.args[0], result));
    if (e.op === "u32" || e.op === "index53") {
      const bound = e.op === "u32" ? 4294967295 : Number.MAX_SAFE_INTEGER;
      return {
        lhs: simple(e.args[0], result),
        rhs: { text: String(Math.min(limit, bound)), bounds: [] },
        op: "≤",
      };
    }
    requireThat(
      ["<", ">", "<=", ">=", "==="].includes(e.op),
      "Expected a native numeric comparison, saw " + e.op,
    );
    const a = simple(e.args[0], result),
      b = simple(e.args[1], result);
    const [lhs, rhs] = e.op.startsWith(">") ? [b, a] : [a, b];
    return { lhs, rhs, op: e.op === "===" ? "≡" : e.op.length === 1 ? "<" : "≤" };
  }
  function branch(c: Expr, yes: Tree, no: Tree): Tree {
    requireThat(--budget > 0, "Native expansion limit reached");
    if (c.op === "true" || c.op === "false") return c.op === "true" ? yes : no;
    if (c.op === "!") return branch(c.args[0], no, yes);
    if (c.op === "&&") return branch(c.args[0], branch(c.args[1], yes, no), no);
    if (c.op === "||") return branch(c.args[0], yes, branch(c.args[1], yes, no));
    if (c.op === "truthy")
      return branch(
        {
          op: ">",
          sort: "boolean",
          args: [c.args[0], { op: "literal", sort: "number", value: 0, args: [] }],
        },
        yes,
        no,
      );
    const test = compare(c);
    requireThat(
      !test.lhs.bounds.length && !test.rhs.bounds.length,
      "Branch on simple operands for the native backend",
    );
    if (test.op === "≡") {
      // Split trichotomy with strict inequalities so that each complement
      // remains a single omega proposition on every reachable path.
      return {
        test: { ...test, op: "<" },
        yes: no,
        no: {
          test: { lhs: test.rhs, rhs: test.lhs, op: "<" },
          yes: no,
          no: yes,
        },
      };
    }
    return { test, yes, no };
  }
  function number(e: Expr, result?: Value): Tree {
    requireThat(--budget > 0, "Native expansion limit reached");
    if (e.op === "arg") return leaf(names[e.value!]);
    if (e.op === "literal") {
      const v = e.value!;
      requireThat(Number.isSafeInteger(v) && v >= 0 && v <= limit, "Literal outside native domain");
      return leaf(String(v));
    }
    if (e.op === "result") {
      requireThat(result, "Unexpected result reference");
      return { leaf: result };
    }
    if (e.op === "if") return branch(e.args[0], number(e.args[1], result), number(e.args[2], result));
    if (e.op === "sign")
      return flat(number(e.args[0], result), (x) => ({
        test: { lhs: { text: "0", bounds: [] }, rhs: x, op: "<" },
        yes: leaf("1", x.bounds),
        no: leaf("0", x.bounds),
      }));
    if (["abs", "trunc", "floor", "ceil", "round"].includes(e.op)) return number(e.args[0], result);
    requireThat(["min", "max", "+", "-", "*"].includes(e.op), "Unsupported native operation " + e.op);
    if (e.op === "*")
      requireThat(
        e.args.some((x) => x.op === "literal"),
        "Native multiplication requires a literal factor",
      );
    return flat(number(e.args[0], result), (a) =>
      flat(number(e.args[1], result), (b) => {
        requireThat(--budget > 0, "Native expansion limit reached");
        const bounds = [...a.bounds, ...b.bounds];
        if (e.op === "min" || e.op === "max") {
          // Both JS arguments are evaluated, so carry both sets of obligations.
          const [yes, no] = e.op === "min" ? [a, b] : [b, a];
          return {
            test: { lhs: a, rhs: b, op: "<" },
            yes: leaf(yes.text, bounds),
            no: leaf(no.text, bounds),
          };
        }
        const text = "(" + a.text + " " + e.op + " " + b.text + ")";
        if (e.op === "-") bounds.push(b.text + " ≤ " + a.text);
        bounds.push(text + " ≤ " + max);
        return leaf(text, bounds);
      }),
    );
  }
  const pre = [...(d.assumptions ?? []).flatMap(terms), ...d.requires.flatMap((c) => terms(c.expr))].filter(
    (e) => !(e.op === (width === 32 ? "u32" : "index53") && e.args[0].op === "arg"),
  );
  for (const p of pre)
    requireThat(
      ["===", "<", ">", "<=", ">="].includes(p.op) &&
        p.args.every((e) => e.op === "arg" || e.op === "literal"),
      "Use simple argument/literal preconditions in native proofs",
    );
  const conditions = pre.map((e) => compare(e));
  const domain = [...names.map((n) => n + " ≤ " + max), ...conditions.map(prop)];
  const specs = d.ensures.flatMap((c) => terms(c.expr));
  const tree = number(d.body);
  function predicate(p: Expr, result: Value, bounds: string[]): string {
    if (p.op === "||" && p.args[0].op === "!") {
      const test = compare(p.args[0].args[0], result);
      requireThat(
        test.lhs.bounds.length === 0 && test.rhs.bounds.length === 0,
        "Use a simple implication premise",
      );
      return prop(test) + " → " + predicate(p.args[1], result, bounds);
    }
    const t = compare(p, result);
    bounds.push(...t.lhs.bounds, ...t.rhs.bounds);
    return prop(t);
  }
  // Construct a small witness for conjunctions of order constraints. The
  // solver checks domain satisfiability and AnTT independently checks this tuple.
  const witness = names.map(() => 0);
  const val = (s: string) => (s.startsWith("x") ? witness[Number(s.slice(1))] : Number(s));
  function relax(a: string, b: string, gap: number) {
    if (!b.startsWith("x")) return;
    const i = Number(b.slice(1));
    witness[i] = raiseWitness(witness[i], val(a), gap);
  }
  for (let i = 0; i < names.length; i++) {
    for (const p of conditions) {
      relax(p.lhs.text, p.rhs.text, Number(p.op === "<"));
      if (p.op === "≡") relax(p.rhs.text, p.lhs.text, 0);
    }
  }
  requireThat(
    witness.every((x) => x <= limit) &&
      conditions.every((p) => {
        const a = val(p.lhs.text),
          b = val(p.rhs.text);
        return p.op === "<" ? a < b : p.op === "≤" ? a <= b : a === b;
      }),
    "No native witness for these preconditions",
  );
  const proof = [
    "pub witness" + id + " : " + names.map((x) => "(" + x + " : ℕ) × ").join("") + "(" + tuple(domain) + ")",
    "witness" + id + " = (" + witness.join(", ") + ", omega)",
    "",
  ];
  let paths = 0;
  function visit(t: Tree, assumptions: string[]) {
    if (!("leaf" in t)) {
      visit(t.yes, [...assumptions, prop(t.test)]);
      visit(t.no, [...assumptions, prop(negate(t.test))]);
      return;
    }
    const bounds = [...t.leaf.bounds];
    const goals = specs.map((p) => predicate(p, t.leaf, bounds));
    const name = "claim" + id + "path" + paths++;
    requireThat(paths <= 128, "Too many native paths");
    proof.push(
      "pub " +
        name +
        " : (" +
        names.join(" ") +
        " : ℕ) → " +
        assumptions.join(" → ") +
        " → " +
        tuple([...bounds, ...goals]),
      name + " " + names.join(" ") + " " + assumptions.map((_, i) => "h" + i).join(" ") + " = omega",
      "",
    );
  }
  visit(tree, domain);
  const name = "verified" + id;
  const rattle = [
    "#[total]",
    "pub fn " + name + "(" + names.map((n) => n + ": " + ty).join(", ") + ") -> " + ty,
    ...(width === 53 ? names.map((n) => "    requires { " + n + " ≤ " + max + " }") : []),
    ...conditions.map((c) => "    requires { " + prop(c) + " }"),
    ...specs.map((p) => "    ensures { " + predicate(p, { text: "result", bounds: [] }, []) + " }"),
    ...(width === 53 ? ["    ensures { result ≤ " + max + " }"] : []),
    "{",
    "    " + executable(tree),
    "}",
    "",
  ];
  return {
    proof: proof.join("\n"),
    rattle: rattle.join("\n"),
    call: name + "(" + witness.join(", ") + ")",
    paths,
    width,
  };
}
export function program(all: Native[]) {
  requireThat(all.length > 0, "No native functions to link");
  return [
    ...all.map((f) => f.rattle),
    "#[total]",
    "fn main() -> u8",
    "    ensures { result ≡ 0 }",
    "{",
    ...all.map((f, i) => "    let answer" + i + " = " + f.call + ";"),
    "    " +
      all.reduceRight(
        (body, f, i) => "if answer" + i + " <= " + (2 ** f.width - 1) + " { " + body + " } else { 1 }",
        "0",
      ),
    "}",
    "",
  ].join("\n");
}
