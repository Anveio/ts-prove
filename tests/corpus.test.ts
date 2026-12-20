import { expect, test } from "bun:test";
import ts from "ts-parser";
import { parse, inspectBody } from "../src/parse.ts";
import { solveSamples } from "../src/provers.ts";
import { ground } from "../bench/corpus/vectors.ts";
import { observe } from "../bench/corpus/evaluator.ts";
import { annotate } from "../bench/fixtures.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

test("contract comments preserve adjacent lint directives and JSDoc types", () => {
  const needle = "export function f(x)";
  const doc = "/** @param {number} x */";
  for (const eol of ["\n", "\r\n"]) {
    for (const directive of [
      "// eslint-disable-next-line @typescript-eslint/no-restricted-types",
      "/* eslint-disable-next-line example */",
      "// @ts-expect-error deliberate test",
      "// @ts-ignore",
      "// biome-ignore lint/example: test",
      "// prettier-ignore",
    ]) {
      for (const group of [
        [doc, directive],
        [directive, doc],
      ]) {
        const prefix = "// File header" + eol;
        const rest = [...group, needle + " { return x; }", ""].join(eol);
        const original = prefix + rest;
        const result = annotate(original, [{ needle, clauses: ["@ensures typeof result === 'number'"] }]);
        expect(result.text).toBe(prefix + result.comments[0] + rest);
        expect(parse("input.js", result.text)[0].params[0].sort).toBe("number");
      }
    }
  }
  const text = "// eslint-disable-next-line one\n// deno-lint-ignore two\nexport const f = () => true;";
  const result = annotate(text, [{ needle: "export const f", clauses: ["@ensures result"] }]);
  expect(result.text).toBe(result.comments[0] + text);
  expect(parse("input.ts", result.text)[0].ensures[0].label).toBe("result");
});

test("Ky lint and distribution observations cover the same annotated file as the application run", () => {
  const read = (name: string) =>
    JSON.parse(readFileSync(resolve(import.meta.dirname, "../bench/integration", name + ".json"), "utf8"));
  const build = read("ky-build");
  const app = read("apps").find((row: { id: string }) => row.id === "ky");
  const input = app.files.find((file: { path: string }) => file.path === build.path);
  expect(build.ref).toBe(app.ref);
  expect(build.before).toBe(input.before);
  expect(build.after).toBe(input.after);
  expect(build.lint.beforeExitCode).toBe(0);
  expect(build.lint.afterExitCode).toBe(0);
  expect(build.lint.placementTest.misplacedExitCode).toBe(1);
  expect(build.builds).toHaveLength(2);
  for (const [i, b] of build.builds.entries()) {
    expect([b.beforeExitCode, b.afterExitCode]).toEqual([0, 0]);
    expect(b.outputs).toHaveLength(i === 0 ? 93 : 62);
    type Pair = { file: string; before: string; after: string };
    const changed = b.outputs.filter((o: Pair) => o.before !== o.after).map((o: Pair) => o.file);
    expect(changed).toEqual(i === 0 ? ["utils/is.d.ts", "utils/is.js", "utils/is.js.map"] : []);
    expect(changed).toEqual(b.changed);
  }
});

test("comment placement can preserve an inline return and distinguish same-named local bindings", () => {
  const text = `function wrap(){return /** @ensures true */ (x:number)=>x;}
 const first={/** @ensures result */ good(){return true;}};
 const second={/** @ensures !result */ good(){return false;}};
 `;
  const defs = parse("x.ts", text);
  expect(defs).toHaveLength(3);
  expect(new Set(defs.map((d) => d.name)).size).toBe(3);
  expect(() =>
    parse(
      "x.ts",
      "/** @ensures true */ function f(){return 1;}\n/** @ensures true */ function f(){return 2;}",
    ),
  ).toThrow(/same scope/);
});
test("the differential oracle detects wrong values, sign, safety, bounds and off-domain input", () => {
  const text = `function f(n:0|1|2|3){
   if(n===3)throw Error();
   if(n===2){while(true){}}
   return n;
 }`;
  const sf = ts.createSourceFile("test.ts", text, ts.ScriptTarget.Latest, true);
  const fn = sf.statements[0];
  if (!ts.isFunctionDeclaration(fn)) throw Error("Missing fn");
  const { body } = inspectBody(sf, fn);
  const query = ground({ ...body, requires: [], ensures: [], sha256: "test" });
  const checks = [0, -0, 1, 2, 3].map((n) => query([n], observe(fn, [n])));
  const bad = [
    query([-0], { kind: "value", value: 0 }),
    query([3], { kind: "value", value: 3 }),
    query([2], { kind: "throw" }),
    query([1], { kind: "value", value: 2 }),
    query([4], { kind: "value", value: 4 }),
  ];
  expect(solveSamples([...checks, ...bad])).toEqual([...checks.map(() => "unsat"), ...bad.map(() => "sat")]);
});
