import { test, expect } from "bun:test";
import { check, Refuted } from "../src/check.ts";
import { lengthPlan } from "../src/lengths.ts";
import { parse } from "../src/parse.ts";
import { solve, solveSamples } from "../src/provers.ts";
import { queries, relaxCodeUnits } from "../src/smt.ts";
import { ground } from "../bench/corpus/vectors.ts";

function example(args: string, body: string, post: string, pre = "true") {
  return parse(
    "text.ts",
    "/** @requires " + pre + " @ensures " + post + " */ function f(" + args + "){return " + body + ";}",
  )[0];
}
function fail(d: ReturnType<typeof example>) {
  try {
    check(d);
  } catch (e) {
    if (e instanceof Refuted) return e;
    throw e;
  }
  throw Error("Missing counterexample");
}
test("indexing methods match JavaScript on code units, fractions and nonfinite positions", () => {
  const positions = [
    0,
    -0,
    1,
    -1,
    2,
    -2,
    3,
    -3,
    0.5,
    -0.9,
    -1.5,
    1.1,
    Number.MIN_VALUE,
    Number.MAX_VALUE,
    NaN,
    Infinity,
    -Infinity,
  ];
  const strings = ["", "x", "a😀b", "\ud800\udfff", "\udfff\udfff", "a\u0000"];
  for (const [read, expected] of [
    ["s[i]", (s: string, i: number) => s[i]],
    ["s.at(i)", (s: string, i: number) => s.at(i)],
    ["s.charAt(i)", (s: string, i: number) => s.charAt(i)],
    ["s.charCodeAt(i)", (s: string, i: number) => s.charCodeAt(i)],
  ] as const) {
    const d = example("s:string,i:number", read, "true");
    const form = ground({ ...d, requires: [], ensures: [] });
    for (const s of strings) {
      const work = positions.map((i) => form([s, i], { kind: "value", value: expected(s, i) }));
      expect(solveSamples(work)).toEqual(work.map(() => "unsat"));
    }
  }
}, 30000);
test("slice, substring and fixed indexes preserve surrogate endpoints and out-of-range values", () => {
  for (const [body, post] of [
    ["s[0]", "result==='\\ud83d'"],
    ["s['1']", "result==='\\ude00'"],
    ["s.at(-1)", "result==='\\ude00'"],
    ["s.at(-3)", "result===undefined"],
    ["s[2]", "result===undefined"],
    ["s[-1]", "result===undefined"],
    ["s.charAt(-1)", "result===''"],
    ["s.charAt(2)", "result===''"],
    ["s.charAt(0.8)", "result==='\\ud83d'"],
    ["s.charCodeAt(0)", "result===55357"],
    ["s.charCodeAt(-1)", "Number.isNaN(result)"],
    ["s.charCodeAt(5)", "Number.isNaN(result)"],
    ["s.slice(-1)", "result==='\\ude00'"],
    ["s.slice(0,-1)", "result==='\\ud83d'"],
    ["s.slice(-1,-2)", "result===''"],
    ["s.substring(2,1)", "result==='\\ude00'"],
    ["s.substring(-5,1)", "result==='\\ud83d'"],
    ["s.slice()", "result===s"],
  ]) {
    expect(check(example("s:string", body, post, "s==='😀'")).claims).toBe(1);
  }
  expect(fail(example("s:string", "s.at(-1)", "result==='a'", "s==='abc'")).model?.result).toBe('"c"');
  expect(() => example("s:string,i:string", "s[i]", "true")).toThrow();
}, 30000);

test("literal, template and primitive conversions have explicit boundaries", () => {
  for (const [args, body, post, pre] of [
    ["b:boolean", "`on: ${b}`", "result===(b?'on: true':'on: false')", "true"],
    ["s:string", "`[${s}]`", "result.startsWith('[')&&result.endsWith(']')", "s.length<=8"],
    ["s:string|null|undefined", "`${s}`", "s!==undefined||result==='undefined'", "true"],
    ["", "`${123}${5n}${false}`", "result==='1235false'", "true"],
    ["s:string", "s.concat('!',false)", "result.endsWith('!false')", "s.length<=8"],
    ["x:unknown", "Boolean(x)", "result===!!x", "true"],
    ["x:boolean", "Number(x)", "result===(x?1:0)", "true"],
    ["x:string", "String(x)", "result===x", "true"],
    ["", "Number('-0')", "Object.is(result,-0)", "true"],
    ["", "String(-0)", "result==='0'", "true"],
  ]) {
    expect(check(example(args, body, post, pre)).claims).toBe(1);
  }
  expect(() => example("x:number", "`${x}`", "true")).toThrow(/conversion/);
  expect(() => example("x:object", "String(x)", "true")).toThrow(/conversion/);
  expect(() => example("x:unknown", "Number(x)", "true")).toThrow(/number/);
  expect(() =>
    parse("local.ts", "const String=1; /** @ensures true */ function f(){return String('x');}"),
  ).toThrow();
}, 30000);

test("length projection is exact only for content-insensitive properties", () => {
  for (const [body, post] of [
    ["s.slice(-2,-1)", "result.length<=1"],
    ["s.substring(4,1)", "result.length<=3"],
    ["s.charAt(0)", "result.length<=1"],
  ]) {
    const d = example("s:string", body, post);
    expect(lengthPlan(d)?.witnessOnly).toBe(false);
    for (const mode of ["exact", "none"] as const)
      for (const q of queries(d, mode)) expect(solve(q.smt)).toBe(q.expect);
  }
  // The solver must find a violation even though the one-character alphabet
  // would miss it. An enormous input is recorded only for a length violation.
  for (const body of ["s==='x'", "s[0]==='x'", "s.startsWith('x')", "s.slice(0,1)==='x'"]) {
    const d = example("s:string", body, "result", "s.length===1");
    expect(queries(d, "exact")[0].stringUnit).toBeUndefined();
    expect(fail(d).model?.s).not.toBe('"x"');
  }
  const projected = fail(example("s:string", "'a'+s", "result.length===0", "s.length===0"));
  expect(projected.model?.s).toBe('""');
  expect(projected.model?.result).toBe("<utf16 length 1>");
  const d = example("scheme:'file'|'http',s:string", "scheme==='http'&&s[0]!=='.'?'.'+s:s", "true");
  const r = fail(d);
  expect(r.query.kind).toBe("returns");
  expect(r.model?.scheme).toBe('"http"');
  expect(r.model?.s).toBe("<utf16 120 x 9007199254740991>");
  const safe = example(
    "scheme:'file'|'http',s:string",
    "scheme==='http'&&s[0]!=='.'?'.'+s:s",
    "true",
    "s.length<20",
  );
  expect(check(safe).claims).toBe(1);
}, 30000);

test("arbitrary code-unit values can only certify a stronger universal claim", () => {
  const safe = example("s:string,i:number", "s.charCodeAt(i)===0?1:2", "Number.isFinite(result)");
  const r = check(safe);
  expect(r.queries.at(-1)?.arbitraryCodeUnits).toBe(true);
  expect(r.queries.at(-1)?.smt).not.toContain("(seq.nth");
  expect(() => relaxCodeUnits(safe, 0)).toThrow(/input-domain/);
  // A SAT answer to the coarser question includes spurious models. Verify
  // the exact check still succeeds and a false claim returns a real input.
  const exact = example("s:string", "s.charCodeAt(0)", "result===97", "s==='a'");
  expect(solve(relaxCodeUnits(exact, 1).smt)).toBe("sat");
  expect(check(exact).queries.at(-1)?.arbitraryCodeUnits).toBeUndefined();
  const bad = fail(example("s:string", "s.charCodeAt(0)", "result===98", "s==='a'"));
  expect(bad.model?.result).toBe("97");
  expect(bad.query.arbitraryCodeUnits).toBeUndefined();
}, 30000);
