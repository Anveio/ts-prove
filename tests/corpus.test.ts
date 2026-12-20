import { expect, test } from "bun:test";
import ts from "ts-parser";
import { parse, inspectBody } from "../src/parse.ts";
import { solveSamples } from "../src/provers.ts";
import { ground } from "../bench/corpus/vectors.ts";
import { observe } from "../bench/corpus/evaluator.ts";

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
