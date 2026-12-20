import { possible, type Expr, type Definition } from "./ir.ts";

// Replacing a UTF-16 string by its length is exact only when no operation
// can observe its contents. If content is observed, a string consisting of
// one repeated code unit can still provide a *concrete counterexample*.
// Never draw a universal conclusion from that narrower domain.
export type LengthPlan = { unit: number; witnessOnly: boolean };
export function lengthPlan(d: Definition): LengthPlan | undefined {
  let textSensitive = false,
    unsupported = false,
    used = false,
    mixed = false,
    unit: number | undefined;
  const seen = new Set<Expr>(),
    observed = new Set<Expr>();
  // Only literals feeding a content test need to use the same alphabet.
  // E.g. path.endsWith('$') ? path+'/' : path observes '$', not '/'.
  function observe(e: Expr) {
    if (observed.has(e)) return;
    observed.add(e);
    if (e.op === "result") observe(d.body);
    if (e.op === "typeOf") mixed = true;
    if (e.op === "string")
      for (let i = 0; i < e.text!.length; i++) {
        const u = e.text!.charCodeAt(i);
        if (unit !== undefined && unit !== u) mixed = true;
        unit = u;
      }
    for (const x of e.args) observe(x);
  }
  function visit(e: Expr) {
    if (seen.has(e)) return;
    seen.add(e);
    if (e.op === "length" || e.op === "validLength") used = true;
    if (["charAt", "slice"].includes(e.op)) unsupported = true;
    if (
      ["startsWith", "endsWith", "includes"].includes(e.op) ||
      (["is", "===", "!=="].includes(e.op) && e.args.some((x) => possible(x).includes("string")))
    ) {
      textSensitive = true;
      for (const x of e.args) observe(x);
    }
    for (const x of e.args) visit(x);
  }
  visit(d.body);
  visit(d.returns);
  if (d.bounded) visit(d.bounded);
  for (const a of d.assumptions ?? []) visit(a);
  for (const c of [...d.requires, ...d.ensures, ...(d.accesses ?? [])]) visit(c.expr);
  if (!used || unsupported || (textSensitive && mixed)) return;
  return { unit: textSensitive && unit !== undefined ? unit : 120, witnessOnly: textSensitive };
}
