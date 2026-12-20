import { type Definition, requireThat } from "./ir.ts";
import { lengthPlan } from "./lengths.ts";
import { queries, type Query } from "./smt.ts";
import { loopWitness, solve, strategy, foundWitness } from "./provers.ts";

// The returned proof scripts always quantify over the full input domain.
// During a check, a restricted sample can only witness failure.
export function obligations(d: Definition) {
  const plan = lengthPlan(d);
  const all = queries(d, "exact").map((q) => ({ ...q, smt: strategy(q.smt) }));
  function decide(index: number): { q: Query; verdict: "sat" | "unsat" } {
    const q = all[index];
    const witness = loopWitness(q, d);
    if (witness) return { q: witness, verdict: "sat" };
    if (plan?.witnessOnly && q.kind === "returns" && q.smt.includes("(seq.++ ")) {
      const special = queries(d, "witness")[index];
      requireThat(special.kind === q.kind && special.stringUnit !== undefined, "Missing witness query");
      if (foundWitness(special.smt)) return { q: special, verdict: "sat" };
    }
    return { q, verdict: solve(q.smt) };
  }
  return { all, decide };
}
