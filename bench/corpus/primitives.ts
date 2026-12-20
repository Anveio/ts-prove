// A deterministic, independent cross-check on primitive operations. Only
// literal expressions defined below are evaluated in Bun. No app input.
import assert from "node:assert/strict";
import { parse } from "../../src/parse.ts";
import { solveSamples } from "../../src/provers.ts";
import { ground } from "./vectors.ts";
import { evaluate, describeValue } from "./engine.ts";
import { transpile, close, compilers } from "./transpile.ts";
import type { Observation } from "./evaluator.ts";

// xorshift32. Draw arbitrary binary64 bit patterns as well as constructed
// boundaries and small fractions. String samples can include lone surrogates.
let state = 0x529061a9;
function next() {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return state >>> 0;
}
const view = new DataView(new ArrayBuffer(8));
const raw = () => {
  view.setUint32(0, next());
  view.setUint32(4, next());
  return view.getFloat64(0);
};
const edge = [
  NaN,
  Infinity,
  -Infinity,
  0,
  -0,
  0.5,
  -0.5,
  Number.MIN_VALUE,
  -Number.MIN_VALUE,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  2 ** 31,
  2 ** 32,
  2 ** 52 - 1,
  Number.MAX_SAFE_INTEGER + 1,
  Number.MAX_SAFE_INTEGER,
  2 ** 83,
  2 ** 84,
  2 ** -1022,
  0.49999999999999994,
  -0.5000000000000001,
];
const pick = () =>
  next() % 4 === 0
    ? edge[next() % edge.length]
    : next() % 3 === 0
      ? (next() | 0) / 2 ** (next() % 33)
      : raw();
const ch = () => String.fromCharCode(next() & 65535);
const text = () => Array.from({ length: next() % 13 }, () => (next() % 4 === 0 ? "e" : ch())).join("");
const number = Array.from({ length: 256 }, () => [pick(), pick(), pick()]);
const string = Array.from({ length: 192 }, () => [
  text(),
  next() % 2 ? ((next() % 37) - 17) / ((next() % 3) + 1) : pick(),
  text(),
]);
const boolean = Array.from({ length: 256 }, () => [!!(next() & 1), !!(next() & 1), !!(next() & 1)]);
const big = Array.from({ length: 192 }, () => [
  BigInt(next() | 0) << BigInt(next() % 83),
  next() % 8 === 0 ? 0n : BigInt(next() | 0),
]);
const groups: [string, string, string[], unknown[][]][] = [
  [
    "number",
    "x:number,y:number,z:number",
    [
      "x+y*z",
      "(x+y)*z",
      "x/(y+z)",
      "x%y",
      "(x*y)%z",
      "(x%y)%z",
      "x>>y",
      "x<<z",
      "x>>>z",
      "(x|y)^z",
      "Math.imul(x,y)",
      "Math.clz32(x)",
      "~x",
      "x&z",
      "Math.fround(x)",
      "Math.round(x)",
      "Math.round(x+y)",
      "Math.sign(x)",
      "Math.trunc(y)",
      "Math.ceil(z)",
      "Math.floor(y)",
      "Math.min(x,Math.max(y,z))",
      "Math.max(Math.min(x,y),z)",
      "Number.isSafeInteger(x/y)",
      "Object.is(x-y,-0)",
      "Math.round(x)===Math.trunc(x)",
      "x!==y?y*z:x/z",
      "x||y||z",
      "x&&y&&z",
      "(x<y&&y<z)||x>z",
      "(x-y)/(x+y)",
      "x===y",
      "(x*0.5+y*0.5)",
      "Math.abs(x)",
    ],
    number,
  ],
  [
    "string",
    "x:string,y:number,z:string",
    [
      "x[y]",
      "x.charCodeAt(y)",
      "x.charAt(y)",
      "x.at(y)",
      "x.at(y)?.length",
      "x.charAt(y)+z",
      "x.endsWith(z)",
      "x.startsWith(z)",
      "x.includes(z)",
      "x.slice(-7, -1)",
      "x.substring(8,2)",
      "x.substring(-3,5)",
      "x.slice(1,-4)",
      "x.slice(-9,5)",
      "x.slice(2,2)",
      "x.slice(-2)",
      "x.slice(-3).length",
      "x.at(y)===z",
      "x.length+y",
      "x.charCodeAt(y)>>>0",
      'x.includes("e")?x.charCodeAt(1):0',
      "x+z",
      "(x+z).at(y)",
    ],
    string,
  ],
  [
    "boolean",
    "x:boolean,y:boolean,z:boolean",
    ["x&&y||z", "x!==y&&z", "x?y:!z", "(x||!y)&&(y||z)", "String(x)+String(z)"],
    boolean,
  ],
  [
    "bigint",
    "x:bigint,y:bigint",
    ["x+y", "x-y", "x*y", "x/y", "x%y", "x<y?x:y", "y===0n?0n:x%y", "x===y", "x>0n?x:-x", "x<y&&x!==y"],
    big,
  ],
];

let comparisons = 0,
  executions = 0,
  probes = 0;
try {
  for (const [type, params, expressions, vectors] of groups) {
    for (const exp of expressions) {
      const source = "/** @ensures true */\nfunction probe(" + params + ") {return " + exp + ";}";
      const [d] = parse("test.ts", source);
      // Drop the marker. Ground compares actual outcomes, including throws.
      const query = ground({ ...d, requires: [], ensures: [] });
      const direct = new Function(...params.split(",").map((x) => x.split(":")[0]), "return " + exp);
      const outcomes = vectors.map((args): Observation => {
        try {
          return { kind: "value", value: direct(...args) };
        } catch {
          return { kind: "throw" };
        }
      });
      const expected = outcomes.map((v) => (v.kind === "value" ? describeValue(v.value, []) : ["throw"]));
      for (const version of compilers) {
        const emitted = await transpile("test.ts", source, version);
        assert.deepEqual(emitted.diagnostics, []);
        const observed = evaluate(emitted.code, vectors, []);
        assert.equal(observed.length, vectors.length);
        for (const [i, row] of observed.entries()) {
          assert.deepEqual(row, expected[i], "Engine mismatch on " + version + " " + exp + " sample " + i);
        }
        executions += observed.length;
      }
      const queries = vectors.map((args, i) => query(args, outcomes[i]));
      for (let j = 0; j < queries.length; j += 32) {
        const batch = queries.slice(j, j + 32);
        for (const [i, answer] of solveSamples(batch).entries()) {
          assert.equal(answer, "unsat", "SMT mismatch on " + exp + " sample " + (i + j));
        }
        comparisons += batch.length;
      }
      probes++;
    }
    console.log(type, expressions.length, "expressions", vectors.length, "inputs each");
  }
} finally {
  await close();
}
const total = { probes, comparisons, executions };
console.log(total);
assert.deepEqual(total, { probes: 72, comparisons: 16320, executions: 32640 });
