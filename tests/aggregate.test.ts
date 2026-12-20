import { test, expect } from "bun:test";
import { parse } from "../src/parse.ts";
import { check, Refuted } from "../src/check.ts";
const def = (text: string) => parse("objects.ts", text)[0];
function fails(text: string) {
  try {
    check(def(text));
  } catch (e) {
    if (e instanceof Refuted) return e;
    throw e;
  }
  throw Error("Expected a refutation");
}
test("the identity of a fresh object is distinct from its inputs and peers", () => {
  const s = `/** @ensures result!==x @ensures result.first===result.last
 * @ensures result.other!==result.first @ensures Object.is(result.first.x,x) */
 function f(x:unknown){const a={x};return {first:a,last:a,other:{x}};}`;
  expect(check(def(s)).claims).toBe(4);
  expect(fails(s.replace("last:a", "last:{x}")).query.kind).toBe("ensures");
  const m = fails(s.replace("other:{x}", "other:a")).model!;
  expect(m["result.other"]).toEqual(m["result.first"]);
  expect(m["result.first.x"]).toEqual(m.x);
  const helper = `const make=()=>({value:0});
 /** @ensures result[0]!==result[1] @ensures result[0].value===0 */
 function f(){return [make(),make()];}`;
  expect(check(def(helper)).claims).toBe(2);
  expect(fails(helper.replace("return [make(),make()]", "const a=make();return [a,a]")).query.kind).toBe(
    "ensures",
  );
  const loop = `/** @ensures result[0]!==result[1] */
 function f(){ let a={}; let b={}; for(let i=0;i<2;i++){a=b;b={};}return [a,b];}`;
  expect(check(def(loop)).claims).toBe(1);
});
test("nested data literals, conditionals, spreads and shallow destructuring", () => {
  const s = `/** @ensures result.path.length===2 @ensures result.path[0].kind==='tag'
 * @ensures result.path[1] === (flag ? 'yes' : 'no') @ensures result.key===1 */
 function f(flag:boolean){
 const k={kind:'tag',key:0};const a=[k];const [first]=a;
 const {key}=first;const b={...first,key:key+1};
 return flag?{...b,path:[...a,'yes']}:{key:1,path:[k,'no']};
 }`;
  expect(check(def(s)).claims).toBe(4);
  const err = fails(s.replace("[k,'no']", "[k,'yes']"));
  expect(err.model?.flag).toBe("false");
  expect(err.model?.["result.path[1]"]).toBe('"yes"');
  expect(err.model?.["result.path[0].kind"]).toBe('"tag"');
  expect(check(def("/** @ensures result===undefined */ function f(){return [1][1];}")).claims).toBe(1);
});
test("reject effectful or ambiguous aggregate operations", () => {
  for (const expr of [
    "({__proto__:null})",
    "({['x']:0})",
    "({get x(){return 0;}})",
    "({m(){return 1;}})",
    "({ ...x })",
    "[...x]",
    "[0,,1]",
    "({}).toString",
    "[1].map",
    "([1][x])",
  ])
    expect(() => def("/** @ensures true */ function f(x:any){return " + expr + ";}")).toThrow();
  expect(() => def("/** @ensures true */ function f(){const a={k:1};a.k=2;return a;}")).toThrow();
  expect(() => def("/** @ensures result==={} */ function f(){return {};}")).toThrow(/create reference/);
});
test("declared data receivers require an explicit, nonstatic receiver contract", () => {
  const rect = `class Rect {constructor(public x:number){} width:number;
 /** @requires plainData(this) @requires this.x===9007199254740992 && this.width===1
 * @ensures result===this.x */
 get right(){return this.x+this.width;}}`;
  expect(check(def(rect)).claims).toBe(1);
  expect(fails(rect.replace("result===", "result>")).model?.result).toBe("9007199254740992");
  for (const bad of [
    rect.replace("@requires plainData(this)", ""),
    rect.replace("get right", "static get right"),
    rect.replace("width:number;", "get width(){return 0;}"),
    rect.replace("width:number;", "static width:number;"),
    rect.replace("width:number;", "accessor width:number;"),
    rect.replace("width:number;", "@dec width:number;"),
    rect.replace("width:number;", "declare width:number;"),
  ])
    expect(() => def(bad)).toThrow();
});
test("numeric string indices cannot bypass a dense bounds check after a guarded read", () => {
  const s = `/** @requires dense(xs) @ensures typeof result==='number' */
 function head(xs:number[]){if(xs.length===1){const a=xs[0];}return xs['0'];}`;
  const bad = fails(s);
  expect(bad.query.kind).toBe("access");
  expect(bad.model?.["xs.length"]).toBe("0");
  expect(check(def(s.replace("@ensures", "@requires xs.length>0 @ensures"))).claims).toBe(1);
  const captured = `let $arg0={x:0};
 /** @requires plainData($arg0) @ensures true */
 function f({x}:{x:number}){$arg0={x:3};return x;}`;
  expect(() => def(captured)).toThrow(/Synthetic/);
});
