import { existsSync, mkdirSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { indexWidth, requireThat, type Definition } from "./ir.ts";
import { obligations } from "./obligations.ts";
import { type Query } from "./smt.ts";
import { checkAnTT, project, counterexample } from "./provers.ts";
import { header, lower, program, type Native } from "./natural.ts";
import { hash } from "./parse.ts";

export type Outcome = {
  kind: Query["kind"];
  label: string;
  line: number;
  verdict: "sat" | "unsat";
  ms: number;
};
export type Result = {
  file: string;
  line: number;
  name: string;
  params: Definition["params"];
  fields?: Definition["fields"];
  preconditions: string[];
  sourceHash: string;
  constants: Definition["constants"];
  claims: number;
  queries: Query[];
  checks: Outcome[];
  native?: Native;
  anttDeclarations?: number;
  elapsedMs: number;
};
export type CheckOptions = { emitOnly?: boolean; requireRattle?: boolean };
export class Refuted extends Error {
  constructor(
    readonly definition: Definition,
    readonly query: Query,
    readonly model?: Record<string, string>,
  ) {
    const at = definition.file + ":" + query.line + " " + definition.name;
    const values = model
      ? Object.entries(model)
          .map(([name, value]) => name + "=" + value)
          .join(", ")
      : "";
    super(
      at +
        " " +
        (query.kind === "domain"
          ? "Empty precondition domain"
          : "Refuted " + query.label + ". " + (model ? "Counterexample " + values : "Model unavailable")),
    );
  }
}
export function check(d: Definition, id = 0, options: CheckOptions = {}): Result {
  const start = performance.now();
  const { all: qs, decide } = obligations(d);
  const checks: Outcome[] = [];
  if (options.requireRattle && !indexWidth(d))
    throw Error(d.name + " needs explicit u32 or index53 domains for Rattle");
  if (!options.emitOnly) {
    for (const index of qs.keys()) {
      const t = performance.now();
      const { q, verdict } = decide(index);
      if (q.arbitraryCodeUnits) qs[index] = q;
      checks.push({
        kind: q.kind,
        label: q.label,
        line: q.line,
        verdict,
        ms: Math.round(performance.now() - t),
      });
      if (verdict !== q.expect) {
        let model;
        if (verdict === "sat")
          try {
            model = counterexample(d, q);
          } catch {
            /* A failed model query never changes a refutation. */
          }
        throw new Refuted(d, q, model);
      }
    }
  }
  const native = indexWidth(d) ? lower(d, id) : undefined;
  const anttDeclarations = native && !options.emitOnly ? checkAnTT(header + native.proof) : undefined;
  return {
    file: d.file,
    line: d.line,
    name: d.name,
    params: d.params,
    fields: d.fields?.length ? d.fields : undefined,
    preconditions: d.requires.map((x) => x.label),
    sourceHash: d.sha256,
    constants: d.constants,
    claims: d.ensures.length,
    queries: qs,
    checks,
    native,
    anttDeclarations,
    elapsedMs: Math.round(performance.now() - start),
  };
}
export const natives = (items: Result[]) => items.flatMap((r) => (r.native ? [r.native] : []));
export function verifyNative(items: Result[]) {
  requireThat(
    items.every((r) => r.native && r.anttDeclarations),
    "Native verification requires checked translations for every function",
  );
  const tmp = mkdtempSync(join(tmpdir(), "ts-prove-native-"));
  try {
    const file = join(tmp, "main.rt");
    writeFileSync(file, program(natives(items)));
    const r = spawnSync("bash", [resolve(import.meta.dirname, "../scripts/native.sh"), file], {
      stdio: ["ignore", 2, 2],
    });
    if (r.error) throw r.error;
    requireThat(r.status === 0, "The native Rattle program was not verified");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
function nativeFiles(results: Result[]) {
  const native = natives(results);
  if (!native.length) return [];
  return [
    { file: "main.rt", text: program(native) },
    { file: "antt-project.json", text: project },
    { file: "src/Lib.antt", text: header + native.map((f) => f.proof).join("\n") },
  ];
}
export function report(results: Result[], nativeChecked = false) {
  return {
    format: 1,
    nativeProgramChecked: nativeChecked,
    nativeFiles: nativeFiles(results).map(({ file, text }) => ({ file, sha256: hash(text) })),
    functions: results.map(({ native, queries, checks, ...r }, i) => ({
      ...r,
      checks,
      obligations: queries.map((q, j) => ({
        file: "f" + i + "-" + j + ".smt2",
        expected: q.expect,
        sha256: hash(q.smt),
        ...(q.arbitraryCodeUnits ? { arbitraryCodeUnits: true } : {}),
      })),
      ...(native ? { translation: { name: "verified" + i, width: native.width, paths: native.paths } } : {}),
      status: !checks.length
        ? "generated"
        : nativeChecked
          ? "Z3 + AnTT + native Rattle"
          : native
            ? "Z3 + AnTT"
            : "Z3",
    })),
  };
}
export function writeBundle(dir: string, items: Result[], nativeChecked = false) {
  requireThat(
    !existsSync(dir) || !readdirSync(dir).length,
    "Choose an empty output folder to avoid mixing proof artifacts",
  );
  mkdirSync(dir, { recursive: true });
  const put = (file: string, text: string) => writeFileSync(join(dir, file), text, { flag: "wx" });
  items.forEach((r, i) => r.queries.forEach((q, j) => put("f" + i + "-" + j + ".smt2", q.smt)));
  const files = nativeFiles(items);
  if (files.length) {
    mkdirSync(join(dir, "src"));
    for (const { file, text } of files) put(file, text);
  }
  put("manifest.json", JSON.stringify(report(items, nativeChecked), null, 2) + "\n");
}
