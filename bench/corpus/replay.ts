// Only hand-reviewed declarations in cases.ts run here. The checker, scanner
// and large corpus measurement never execute application files.
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import ts from "ts-parser";
import { hash } from "../../src/parse.ts";
import { allocations } from "../../src/aggregate.ts";
import type { Definition } from "../../src/ir.ts";
import { cases, type Case } from "./cases.ts";
import { metadata, declarations, describe } from "./selected.ts";

export function concrete(s: string, objects: Map<string, unknown>): unknown {
  const repeated = s.match(/^<utf16 (\d+) x (\d+)>$/);
  if (repeated) {
    const n = Number(repeated[2]);
    assert.ok(n <= 131072, "Abstract string too long to materialize");
    return String.fromCharCode(Number(repeated[1])).repeat(n);
  }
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
  // Materialize every projected value needed by this reviewed counterexample.
  for (const [i, p] of d.params.entries()) {
    const base = args[i];
    for (const [name, value] of Object.entries(model)) {
      if (name.startsWith(p.name + ".")) {
        const key = name.slice(p.name.length + 1);
        if (Array.isArray(base) && key === "length") {
          const n = Number(value);
          assert.ok(Number.isInteger(n) && n >= 0 && n <= 32);
          base.length = n;
        } else
          Object.defineProperty(base, key, {
            value: concrete(value, objects),
            enumerable: true,
            configurable: true,
          });
      } else if (name.startsWith(p.name + "[")) {
        assert.ok(Array.isArray(base));
        const pos = Number(name.slice(p.name.length + 1, -1));
        assert.ok(Number.isInteger(pos) && pos >= 0 && pos < 32);
        base[pos] = concrete(value, objects);
      }
    }
    if (Array.isArray(base))
      for (let j = 0; j < base.length; j++) assert.ok(Object.hasOwn(base, j), "Incomplete witness array");
  }
  const receiver = d.params.at(-1)?.name === "this" ? args.pop() : undefined;
  const fresh = allocations(d.body);
  function compare(actual: unknown, path: string) {
    const token = model[path];
    assert.ok(token !== undefined, "Missing model result " + path);
    const m = token.match(/^<(object|array) -(\d+)>$/);
    const obj = m && fresh.get(Number(m[2]));
    if (!obj || objects.has(token)) {
      assert.ok(Object.is(actual, concrete(token, objects)), describe(c) + " runtime disagrees at " + path);
      return;
    }
    assert.ok(actual !== null && typeof actual === "object");
    assert.equal(Array.isArray(actual), obj.op === "newArray");
    assert.ok(![...objects.values()].includes(actual), "Expected a new reference");
    objects.set(token, actual);
    assert.deepEqual(Object.keys(actual), obj.keys!);
    for (const key of obj.keys!) {
      const field = Object.getOwnPropertyDescriptor(actual, key);
      assert.ok(field && "value" in field);
      compare(field.value, path + (obj.op === "newArray" ? "[" + key + "]" : "." + key));
    }
  }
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
    ".call(receiver,...args);\n" +
    "checks=(function(" +
    params +
    "){const result=observed;return [" +
    expressions.map((x) => "(" + x + ")").join(",") +
    "]}).call(receiver,...args);";
  const js = ts.transpileModule(harness, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const context = { args, receiver, exports: {}, observed: undefined as unknown, checks: [] as boolean[] };
  runInNewContext(js, context, { timeout: 2000, contextCodeGeneration: { strings: false, wasm: false } });
  compare(context.observed, "result");
  assert.deepEqual(
    [...context.checks],
    [...c.ensures.map(() => true), false],
    describe(c) + " control did not fail at runtime",
  );
  return { status: "replayed", model };
}
