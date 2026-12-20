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
  expect(() => def(src.replace("xs[0];", "xs[xs.length];"))).toThrow();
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
