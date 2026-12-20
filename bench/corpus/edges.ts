import type { Option } from "../../src/types.ts";
import type { Expr } from "../../src/ir.ts";
import { inputs } from "./vectors.ts";

// Additional finite test values only for refuting a universal claim.
// The ground SMT witness must also satisfy all type and contract predicates.
export function* edges(domains: Option[][], body: Expr) {
  const seeds = inputs(domains);
  yield* seeds.filter((row) => !row.some((x) => typeof x === "number" && !Number.isFinite(x)));
  if (!domains.length) return;
  const strings = new Set<string>(),
    seen = new Set<Expr>();
  function visit(v: Expr) {
    if (seen.has(v)) return;
    seen.add(v);
    if (v.op === "string") strings.add(v.text!);
    v.args.forEach(visit);
  }
  visit(body);
  const cases = [
    0,
    Number.MAX_VALUE,
    -Number.MAX_VALUE,
    1e308,
    -1e308,
    Number.MIN_VALUE,
    -Number.MIN_VALUE,
    -1,
    1,
    2,
    0.5,
  ];
  const choices = domains.map((d, i) => {
    const numbers = d.some((x) => x.kind === "number" && !x.value) ? cases : [];
    const text = d.some((x) => x.kind === "string" && !x.value) ? [...strings].slice(0, 32) : [];
    return [...new Set<unknown>([...numbers, ...text, ...seeds.slice(0, 5).map((row) => row[i])])].filter(
      (x) => typeof x !== "number" || Number.isFinite(x),
    );
  });
  if (choices.some((a) => !a.length)) return;
  // Cycle through adjacent extremes first, then enumerate a bounded product.
  const n = Math.max(...choices.map((p) => p.length));
  for (let t = 0; t < n; t++)
    for (let k = 1; k <= 3; k++) yield choices.map((p, i) => p[(t + k * i) % p.length]);
  const count = Math.min(
    8192,
    choices.reduce((n, p) => n * p.length, 1),
  );
  for (let i = 0; i < count; i++) {
    let k = i;
    yield choices.map((p) => {
      const item = p[k % p.length];
      k = Math.floor(k / p.length);
      return item;
    });
  }
}
