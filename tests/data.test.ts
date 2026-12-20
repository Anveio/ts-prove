import { test, expect } from "bun:test";
import { parse } from "../src/parse.ts";
import { check, Refuted } from "../src/check.ts";
const def = (s: string, unroll = 8) => parse("file.ts", s, new Map(), { unroll })[0];
function fail(s: string, unroll = 8) {
  try {
    check(def(s, unroll));
  } catch (e) {
    if (e instanceof Refuted) return e;
    throw e;
  }
  throw Error("Expected a concrete counterexample");
}
test("record projections require a data contract, even on readonly fields", () => {
  const s = `interface Request {readonly code?:number; readonly type:string}
 /** @requires plainData(r) @ensures !result||r.code===401 @ensures !result||r.type==='auth' */
 function f(r:Request){return r.code===401&&r.type==='auth';}`;
  expect(check(def(s)).claims).toBe(2);
  for (const bad of [
    s.replace("@requires plainData(r)", ""),
    s.replace("plainData(r)", "plainData(r)||true"),
    s.replace("plainData(r)", "!plainData(r)"),
    s.replace("plainData(r)", "dense(r)"),
    s.replace("readonly code?:number", "get code():number"),
    s.replace("r:Request", "r:unknown"),
    s.replace("r:Request", "r?:Request"),
    s.replace("return r.code", "r.code=401;return r.code"),
    s.replace("r.code===", "r.missing==="),
  ])
    expect(() => def(bad)).toThrow();
  expect(fail(s.replace("r.code===401&&", "")).query.kind).toBe("ensures");
});
test("aliases cannot contradict projected values, including both signs of zero", () => {
  const s = `type P={readonly x:number}
 /** @requires plainData(a) @requires plainData(b) @requires a===b @ensures Object.is(result,b.x) */
 function f(a:P,b:P){return a.x;}`;
  expect(check(def(s)).claims).toBe(1);
  expect(fail(s.replace("a===b", "a===b && !Object.is(a.x,b.x)")).query.kind).toBe("domain");
  expect(fail(s.replace("a===b", "a!==b")).query.kind).toBe("ensures");
  const aliased = `/** @requires dense(a) @requires dense(b) @requires a===b @requires a.length>0
 * @ensures Object.is(result,b[0]) */
 function same(a:number[],b:number[]){return a[0];}`;
  expect(check(def(aliased)).claims).toBe(1);
  expect(fail(aliased.replace("b:number[]", "b:string[]")).query.kind).toBe("domain");
});
test("renamed parameters, destructured entries and fixed tuples", () => {
  const code = `/** @requires plainData($arg0) @ensures result===x||result===1 */
 function f({v:x=1}:{v?:bigint|number}){return x;}`;
  // NaN is a number, so a reflexive === claim needs strengthening.
  expect(fail(code).model?.["$arg0.v"]).toBe("NaN");
  expect(check(def(code.replace("result===x", "Object.is(result,x)"))).claims).toBe(1);
  const tuple = `/** @requires dense($arg0) @ensures result>=x&&result>=y */
 function max([x,y]:readonly [bigint,bigint]){return x>y?x:y;}`;
  expect(check(def(tuple)).claims).toBe(1);
  expect(fail(tuple.replace("x>y", "x<y")).query.kind).toBe("ensures");
  const locals = `/** @requires plainData(p) @ensures result===p.x+p.y */
 function f(p:{x:bigint;y:bigint}){const {x:a,y}=p;return a+y;}`;
  expect(check(def(locals)).claims).toBe(1);
  expect(() => def(locals.replace("{x:a,y}", "{x:a,...y}"))).toThrow();
  expect(() => def(tuple.replace("return x>y", "return $arg0[0]>y"))).toThrow(/Synthetic/);
});
test("array bounds are proved on the path of the read, including inside the specification", () => {
  const src = `/** @requires dense(xs) @requires xs.length>0 @ensures Object.is(result,xs[0]) */
 function head<T>(xs:readonly T[]){return xs[0];}`;
  expect(check(def(src)).checks.some((c) => c.kind === "access")).toBe(true);
  const unguarded = fail(src.replace("xs.length>0", "xs.length===0"));
  expect(unguarded.query.kind).toBe("access");
  expect(unguarded.model?.["xs.length"]).toBe("0");
  expect(unguarded.model?.["xs[0]"]).toBeUndefined();
  expect(fail(src.replace("xs.length>0", "xs[0]===1 && xs.length>0")).query.kind).toBe("access");
  expect(check(def(src.replace("xs.length>0", "xs.length>0 && xs[0]===1"))).claims).toBe(1);
  expect(
    fail(
      src
        .replace("xs.length>0", "xs.length>0 @requires xs.length===1")
        .replace("result,xs[0]", "result,xs[1]"),
    ).query.kind,
  ).toBe("access");
  expect(fail(src.replace("xs[0];", "xs[xs.length];")).query.kind).toBe("access");
  expect(() => def(src.replace("@requires dense(xs)", ""))).toThrow();
});
test("for of dense arrays and tuples proves the bound rather than assuming the iteration count", () => {
  const text = `/** @requires dense(xs) @requires xs.length<=4
 * @ensures xs.length!==2 || result===xs[1]+xs[0]
 * @ensures xs.length!==0 || result===0n */
 function sum(xs:readonly bigint[]){let v=0n;for(const x of xs){v+=x;}return v;}`;
  expect(check(def(text, 4)).claims).toBe(2);
  expect(fail(text.replace("<=4", "===5"), 4).query.kind).toBe("bound");
  expect(fail(text.replace("v+=x", "v-=x"), 4).query.kind).toBe("ensures");
  expect(check(def(text.replace("readonly bigint[]", "[bigint,bigint]"), 2)).claims).toBe(2);
  expect(check(def(text.replace("xs:readonly bigint[]", "...xs:bigint[]"), 4)).claims).toBe(2);
  expect(() => def(text.replace("v+=x", "xs[0]=x"))).toThrow();
  expect(() => def(text.replace("const x", "using x"))).toThrow();
}, 30000);
test("a dense input length is a uint32 and never negative zero", () => {
  const text = `/** @requires dense(xs) @ensures u32(result)&&!Object.is(result,-0) */
 function length(xs:string[]){return xs.length;}`;
  expect(check(def(text)).claims).toBe(1);
  expect(fail(text.replace("u32(result)", "result<4294967295")).model?.result).toBe("4294967295");
});

test("symbolic reads require a valid integer in range on the executing path", () => {
  const src = `/** @requires dense(xs) @requires xs.length===2 @requires u32(i)&&i<xs.length
    @ensures Object.is(result,xs[i]) @ensures i!==0||Object.is(result,xs[0]) */
  function pick(xs:number[],i:number){return xs[i];}`;
  expect(check(def(src)).claims).toBe(2);
  for (const value of ["-1", "0.5", "2", "NaN", "Infinity", "-Infinity", "4294967295"]) {
    const miss = fail(src.replace("u32(i)&&i<xs.length", "Object.is(i," + value + ")"));
    expect(miss.query.kind).toBe("access");
    expect(Object.keys(miss.model!).some((k) => k.includes("?"))).toBe(false);
  }
  const negative = src.replace("u32(i)&&i<xs.length", "Object.is(i,-0) && Number.isNaN(xs[0])");
  expect(check(def(negative)).claims).toBe(2);
  const counter = fail(negative.replace("Object.is(result,xs[i])", "result===xs[i]"));
  expect(counter.query.kind).toBe("ensures");
  expect(counter.model?.["xs[0]"]).toBe("NaN");
  expect(counter.model?.["i"]).toBe("-0");
  const guarded = `/** @requires dense(xs) @ensures !u32(i)||i>=xs.length||Object.is(result,xs[i]) */
  function pick(xs:number[],i:number){if(!Number.isInteger(i)||i<0||i>=xs.length)return;return xs[i];}`;
  expect(check(def(guarded)).claims).toBe(1);
  expect(fail(guarded.replace("!Number.isInteger(i)||", "")).query.kind).toBe("access");
  expect(fail(src.replace("u32(i)&&i<xs.length", "xs[i]===0 && u32(i)&&i<xs.length")).query.kind).toBe(
    "access",
  );
}, 30000);

test("index equality determines when symbolic projections alias", () => {
  const src = `/** @requires dense(a) @requires dense(b) @requires a===b
   @requires u32(i)&&i<a.length @requires u32(j)&&j<b.length @requires i===j
   @ensures Object.is(result,b[j]) */
 function read(a:number[],b:number[],i:number,j:number){return a[i];}`;
  expect(check(def(src)).claims).toBe(1);
  expect(fail(src.replace("@requires a===b", "")).query.kind).toBe("ensures");
  expect(fail(src.replace("@requires i===j", "")).query.kind).toBe("ensures");
  expect(
    fail(
      src
        .replace("i===j", "Object.is(i,0)&&Object.is(j,-0)&&Object.is(a[i],-0)")
        .replace("Object.is(result,b[j])", "Object.is(b[j],0)"),
    ).model?.["b[0]"],
  ).toBe("-0");
  const self = src.replace("b[j]", "a[j]").replace("@requires a===b", "");
  expect(check(def(self)).claims).toBe(1);
  const different = src.replace("b:number[]", "b:string[]");
  expect(fail(different).query.kind).toBe("domain");
}, 30000);

test("dynamic reads distinguish tuples, known lengths and unmodeled objects", () => {
  const pair = `/** @requires dense(p) @requires i===0||i===1
  @ensures i!==1||typeof result==='string' @ensures i!==0||typeof result==='number' */
  function f(p:readonly [number,string],i:number){return p[i];}`;
  expect(check(def(pair)).claims).toBe(2);
  expect(fail(pair.replace("i===0||i===1", "i===2")).query.kind).toBe("access");
  const fresh = `/** @ensures i!==1||result==='ok' @ensures i===0||i===1||result===undefined */
 function f(i:number){return [1,'ok'][i];}`;
  expect(check(def(fresh)).claims).toBe(2);
  expect(fail(fresh.replace("i!==1", "i!==0")).query.kind).toBe("ensures");
  expect(() => def(fresh.replace("[1,'ok']", "({ok:1})"))).toThrow(/Dynamic/);
  const last = `/** @requires dense(xs) @requires xs.length===2 @ensures Object.is(xs[result],xs[1]) */
   function index(xs:number[]){return xs.length-1;}`;
  expect(check(def(last)).claims).toBe(1);
  expect(fail(last.replace("length-1", "length")).query.kind).toBe("access");
}, 30000);
