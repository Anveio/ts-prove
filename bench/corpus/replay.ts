// Only hand-reviewed declarations in cases.ts run here. The checker, scanner
// and large corpus measurement never execute application files.
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import ts from "ts-parser";
import { hash } from "../../src/parse.ts";
import type { Definition } from "../../src/ir.ts";
import { cases, type Case } from "./cases.ts";
import { metadata, declarations, describe } from "./selected.ts";

function concrete(s: string, objects: Map<string, unknown>): unknown {
  if (s === "undefined") return undefined;
  if (s === "true" || s === "false" || s === "null" || s.startsWith('"')) return JSON.parse(s);
  if (/^-?\d+n$/.test(s)) return BigInt(s.slice(0, -1));
  if (/^<(object|array|function|symbol) -?\d+>$/.test(s)) {
    if (!objects.has(s)) {
      const v = s.startsWith("<array")
        ? []
        : s.startsWith("<object")
          ? {}
          : s.startsWith("<function")
            ? () => {}
            : Symbol();
      objects.set(s, v);
    }
    return objects.get(s);
  }
  assert.ok(s === "NaN" || (s.trim() !== "" && !Number.isNaN(Number(s))), "Unreadable model value " + s);
  return Number(s);
}
export function replay(c: Case, source: string, d: Definition, model: Record<string, string>) {
  assert.ok(cases.includes(c) && hash(source) === metadata(c).hash);
  const { target, params, source: code } = declarations(c, source);
  const objects = new Map<string, unknown>();
  const args = d.params.map((p) => {
    assert.ok(Object.hasOwn(model, p.name));
    return concrete(model[p.name], objects);
  });
  const result = concrete(model.result, objects);
  // A separate predicate closure repeats the function's parameter list so
  // that entry defaults (e.g. end = 0) have their actual initialized values.
  const predicate = c.control[1];
  const expressions = [...c.ensures, predicate];
  const names = d.params.map((p) => p.name);
  assert.ok(names.every((n) => /^[a-zA-Z_$][\w$]*$/.test(n)));
  const harness =
    code +
    "\n;observed=" +
    target +
    "(...args);\n" +
    "checks=((" +
    params +
    ")=>{const result=observed;return [" +
    expressions.map((x) => "(" + x + ")").join(",") +
    "]})(...args);";
  const js = ts.transpileModule(harness, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const context = { args, exports: {}, observed: undefined as unknown, checks: [] as boolean[] };
  runInNewContext(js, context, { timeout: 2000, contextCodeGeneration: { strings: false, wasm: false } });
  assert.ok(Object.is(context.observed, result), describe(c) + " runtime disagrees with model");
  assert.deepEqual(
    [...context.checks],
    [...c.ensures.map(() => true), false],
    describe(c) + " control did not fail at runtime",
  );
  return { status: "replayed", model };
}
