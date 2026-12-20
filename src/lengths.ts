import { possible, type Expr, type Definition } from "./ir.ts";

// When only lengths are observed, replacing every string with its length is
// exact. Otherwise restrict inputs to a small language to *look for failure*
// only. A successful proof must always use the unrestricted domain.
export type LengthPlan = { unit: number; witnessOnly: boolean; words?: string[] };
export function lengthPlan(d: Definition): LengthPlan | undefined {
  let sensitive = false,
    unsupported = false,
    used = false,
    mixed = false,
    unit: number | undefined;
  const strings = new Set<string>();
  const seen = new Set<Expr>(),
    observed = new Set<Expr>(),
    positions = new Set<number>();
  let arbitraryNeedle = false,
    computed = false;
  // Track every value that can affect a content comparison, including data
  // flowing through tagged unions, projections, helper results and branches.
  function observe(e: Expr) {
    if (observed.has(e)) return;
    observed.add(e);
    if (e.op === "result") observe(d.body);
    if (e.op === "typeOf") unsupported = true;
    if (e.op === "concat" || e.op === "slice" || e.op === "sliceRange") computed = true;
    if (e.op === "string") {
      strings.add(e.text!);
      for (let i = 0; i < e.text!.length; i++) {
        const u = e.text!.charCodeAt(i);
        if (unit !== undefined && unit !== u) mixed = true;
        unit = u;
      }
    }
    for (const x of e.args) observe(x);
  }
  function visit(e: Expr) {
    if (seen.has(e)) return;
    seen.add(e);
    if (e.op === "length" || e.op === "validLength") used = true;
    if (e.op === "charCodeAt") unsupported = true;
    if (e.op === "charAt" || e.op === "relativeAt") {
      if (e.value === undefined) unsupported = true;
      else positions.add(e.op === "relativeAt" ? -e.value : e.value);
    }
    const pattern = ["startsWith", "endsWith", "includes"].includes(e.op);
    if (pattern && e.args[1].op !== "string") arbitraryNeedle = true;
    if (
      pattern ||
      (["is", "===", "!=="].includes(e.op) && e.args.some((x) => possible(x).includes("string")))
    ) {
      sensitive = true;
      for (const x of e.args) observe(x);
    }
    for (const x of e.args) visit(x);
  }
  visit(d.body);
  visit(d.returns);
  if (d.bounded) visit(d.bounded);
  for (const p of d.projections ?? []) visit(p.index);
  for (const a of d.assumptions ?? []) visit(a);
  for (const c of [...d.requires, ...d.ensures, ...(d.accesses ?? [])]) visit(c.expr);
  if (!used || unsupported) return;
  if (!sensitive) return { unit: 120, witnessOnly: false };
  // One-letter alphabets are closed under concatenation and slicing.
  if (!mixed && !positions.size) return { unit: unit ?? 120, witnessOnly: true };
  // For a mixed alphabet, content-sensitive operations must see only
  // literals, one-unit extractions or caller values. Concatenation and slice
  // results can flow only to length and truthiness checks in this mode.
  if (computed || arbitraryNeedle || strings.size > 48 || positions.size > 16) return;
  for (const s of [...strings]) for (const i of positions) strings.add(s.at(i) ?? "");
  const words = [...strings].filter((s) => !/^x*$/.test(s));
  if (words.length > 96) return;
  return { unit: 120, witnessOnly: true, words };
}

// Nonnegative integers represent repetitions of one code unit. For the
// witness search only, distinct negative tags represent finite literals
// outside that alphabet. No user string is pasted into a solver script.
export function dictionary(words: string[]) {
  const tag = (s: string) => {
    const i = words.indexOf(s);
    return i < 0 ? String(s.length) : "(- " + (i + 1) + ")";
  };
  const select = (x: string, f: (s: string) => string, otherwise: string) =>
    words.reduceRight(
      (rest, w, i) => "(ite (= " + x + " (- " + (i + 1) + ")) " + f(w) + " " + rest + ")",
      otherwise,
    );
  const length = (x: string) => (words.length ? "(sizeOf " + x + ")" : x);
  const definitions = words.length
    ? [
        "(define-fun sizeOf ((v Units)) Int " + select("v", (w) => String(w.length), "v") + ")",
        "(define-fun validLength ((s Units)) Bool (and (<= (- " +
          words.length +
          ") s) (<= s 9007199254740991)))",
      ]
    : [];
  function test(x: string, op: "startsWith" | "endsWith" | "includes", literal: string) {
    const fallback = /^x*$/.test(literal) ? "(<= " + literal.length + " " + x + ")" : "false";
    return select(x, (w) => String(w[op](literal)), fallback);
  }
  function at(x: string, i: number) {
    const exists = i < 0 ? "(>= " + x + " " + -i + ")" : "(> " + x + " " + i + ")";
    return select(x, (w) => tag(w.at(i) ?? ""), "(ite " + exists + " 1 0)");
  }
  return { tag, definitions, length, test, at };
}
