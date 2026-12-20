import { type Definition, requireThat, terms } from "./ir.ts";
import { missing } from "./values.ts";
import { lengthPlan } from "./lengths.ts";
import { queries, relaxCodeUnits, type Query } from "./smt.ts";
import { loopWitness, solve, strategy, foundWitness } from "./provers.ts";

// A finite result may be independent of the code units a branch observes.
export function strongerProof(d: Definition, index: number, q: Query): Query | undefined {
  if (q.kind !== "ensures" || !q.smt.includes("(seq.nth ") || q.smt.includes("(assert (not true))")) return;
  const broad = relaxCodeUnits(d, index);
  requireThat(q.label === broad.label && q.expect === "unsat", "Expected a matching violation query");
  try {
    if (solve("(set-option :rlimit 18000000)\n" + broad.smt) === "unsat") return broad;
  } catch (e) {
    if (!/did not decide|memory exceeded|out of memory/i.test((e as Error).message)) throw e;
  }
}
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
    // Any failed conjunct of normal return is sufficient, even if the
    // full return expression observes string contents in a later branch.
    // Retain all entry requirements. A projection may depend on the result,
    // so only omit the body for functions without projected data.
    if (!plan && q.kind === "returns" && !d.fields?.length && q.smt.includes("(seq.++ ")) {
      for (const part of terms(d.returns).slice(0, 8)) {
        const sample = { ...d, body: missing(), returns: part, ensures: [], bounded: undefined };
        if (!lengthPlan(sample)) continue;
        const special = queries(sample, "witness").find((s) => s.kind === "returns");
        if (special && foundWitness(special.smt)) return { q: special, verdict: "sat" };
      }
    }
    const broad = strongerProof(d, index, q);
    if (broad) return { q: broad, verdict: "unsat" };
    return { q, verdict: solve(q.smt) };
  }
  return { all, decide };
}
