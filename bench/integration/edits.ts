// Compare the original and edited bodies against the very same conditions.
// Neither the original files nor their dependencies run on the host.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Case } from "../corpus/cases.ts";
import { definition, metadata, original, declarations } from "../corpus/selected.ts";
import { concrete } from "../corpus/replay.ts";
import { describeValue, evaluate } from "../corpus/engine.ts";
import { close, compilers, transpile } from "../corpus/transpile.ts";
import { hash } from "../../src/parse.ts";
import { check, Refuted } from "../../src/check.ts";
import { changes, target, updated, substitute } from "./changes.ts";

const ids = process.argv.slice(2).filter((x) => !x.startsWith("--"));
const folder = resolve(import.meta.dirname, "../../.cache/analysis/edits");
mkdirSync(folder, { recursive: true });
const queries = new Map<string, string>();
function save(smt: string, verdict: string) {
  const sha256 = hash(smt);
  assert.equal(queries.get(sha256) ?? verdict, verdict);
  queries.set(sha256, verdict);
  writeFileSync(join(folder, sha256 + ".smt2"), smt);
  return { sha256, verdict };
}
function verify(c: Case, src: string) {
  const result = check(definition(c, src));
  assert.equal(result.claims, c.ensures.length);
  return result.queries.map((q, i) => save(q.smt, result.checks[i].verdict));
}
async function replay(c: Case, src: string, inputs: string[], output: string, goal?: string) {
  const extracted = declarations(c, src);
  const decl = extracted.source.replace(/^export\s+/gm, "");
  const refs = new Map<string, unknown>();
  const args = inputs.map((v) => concrete(v, refs));
  const out = concrete(output, refs);
  const opaque = [...refs.values()];
  const body = decl + "\nconst probe=" + extracted.target + ";";
  const requirements = [...(c.assumptions ?? []), c.requires].filter(Boolean);
  // These cases have primitive inputs. Replay the actual expression on the
  // same argument list and check a failing postcondition inside QuickJS.
  const checkExpr =
    [...requirements.map((x) => "(" + x + ")"), ...(goal ? ["!(" + goal + ")"] : [])].join("&&") || "true";
  const witness =
    decl +
    "\nconst probe=function(" +
    extracted.params +
    "){const result=" +
    extracted.target +
    "(...arguments);return " +
    checkExpr +
    ";};";
  for (const v of compilers) {
    const a = await transpile(c.path, body, v);
    assert.deepEqual(a.diagnostics, []);
    assert.deepEqual(evaluate(a.code, [args], opaque), [describeValue(out, opaque)], v + " return");
    const b = await transpile(c.path, witness, v);
    assert.deepEqual(b.diagnostics, []);
    assert.deepEqual(evaluate(b.code, [args], opaque), [["boolean", true]], v + " obligations");
  }
}
async function failure(c: Case, src: string) {
  const d = definition(c, src);
  try {
    check(d);
  } catch (e) {
    if (!(e instanceof Refuted)) throw e;
    assert.equal(e.query.kind, "ensures");
    assert.ok(c.ensures.includes(e.query.label));
    const model = e.model;
    assert.ok(model);
    await replay(
      c,
      src,
      d.params.map((p) => model[p.name]),
      model.result,
      e.query.label,
    );
    return { failed: e.query.label, model, violation: save(e.query.smt, "sat") };
  }
  throw Error("Expected a counterexample for " + c.project + "/" + c.name);
}
const records = [];
try {
  for (const change of changes) {
    const c = target(change);
    if (ids.length && !ids.includes(c.project) && !ids.includes(change.id)) continue;
    const meta = metadata(c);
    const src = await original(c);
    const text = substitute(src, change);
    const edited = updated(c, change);
    const baseline = verify(c, src);
    await replay(c, src, change.args, change.before);
    let proof, followup;
    if (change.followup) {
      proof = { verified: verify(edited, text) };
      const extra = { ...edited, ensures: [...edited.ensures, change.followup] };
      followup = { baseline: verify({ ...c, ensures: extra.ensures }, src), ...(await failure(extra, text)) };
    } else proof = await failure(edited, text);
    // A readable fixed witness supplements the solver model. It too must
    // fail a real condition, even if it violates a different conjunct.
    const goal = change.followup ?? c.ensures.map((s) => "(" + s + ")").join("&&");
    await replay(edited, text, change.args, change.after, goal);
    const source = "https://github.com/" + meta.repo + "/blob/" + meta.sha + "/" + c.path + "#L" + c.line;
    records.push({
      id: change.id,
      source,
      original: meta.hash,
      modified: hash(text),
      baseline,
      proof,
      followup,
    });
    console.log(change.id + " verified the original " + c.ensures.length + " postconditions.");
    console.log("  " + change.from + "  →  " + change.to);
    console.log(
      "  (" +
        change.args.join(", ") +
        ") gave " +
        change.before +
        " originally and " +
        change.after +
        " after editing.",
    );
    console.log(
      "failed" in proof
        ? "  The edit violates " + proof.failed
        : "  The edit passes the original claims. It violates the follow-up " + followup?.failed,
    );
  }
  assert.ok(records.length);
  for (const id of ids)
    assert.ok(
      records.some((r) => r.id === id || r.id.startsWith(id + "/")),
      "Unknown case " + id,
    );
} finally {
  await close();
}
const data = JSON.stringify({ compilers, records }, null, 2) + "\n";
writeFileSync(join(folder, ids.length ? "subset.json" : "checks.json"), data);
if (!ids.length) {
  const dest = join(import.meta.dirname, "edits.json");
  if (process.argv.includes("--record")) writeFileSync(dest, data);
  const stable = (s: string) => JSON.parse(s, (k, v) => (k === "model" ? undefined : v));
  assert.deepEqual(stable(data), stable(readFileSync(dest, "utf8")));
}
console.log(
  "Replayed " + records.length + (records.length === 1 ? " edit" : " edits") + " in both compiler outputs.",
);
