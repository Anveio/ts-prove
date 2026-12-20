import { test, expect } from "bun:test";
import { parse } from "../src/parse.ts";
import { check, Refuted } from "../src/check.ts";
const make = (args: string, body: string, post: string, pre = "true", type = "") =>
  parse(
    "x.ts",
    type +
      "\n/** @requires " +
      pre +
      " @ensures " +
      post +
      " */\nfunction f(" +
      args +
      "){return " +
      body +
      ";}",
  )[0];
function fail(d: ReturnType<typeof make>) {
  try {
    check(d);
  } catch (e) {
    if (e instanceof Refuted) return e;
    throw e;
  }
  throw Error("Expected a refuted guarantee");
}
test("UTF-16 includes lone surrogates and indexes code units", () => {
  for (const [body, post] of [
    ["s.length", "result>=0"],
    ["s.startsWith('a')", "!result||s.includes('a')"],
    ["s.endsWith('oo')", "!result||s.length>=2"],
    ["s.charAt(0)", "result.length<=1"],
    ["s.slice(2,4)", "result.length<=2"],
    ["'\\ud800'", "result.length===1"],
    ["s.slice(3,1)", "result===''"],
  ])
    expect(check(make("s:string", body, post)).claims).toBe(1);
  expect(fail(make("s:string", "s.length", "result===1", "s==='😀'")).model).toEqual({
    s: '"😀"',
    result: "2",
  });
  expect(fail(make("s:string", "s.charAt(0)", "result==='😀'", "s==='😀'")).model?.result).toBe('"\\ud83d"');
  expect(check(make("s:string", "s+'!'", "result.endsWith('!')", "s.length<=8")).checks[1].kind).toBe(
    "returns",
  );
}, 30000);
test("integer division truncates toward zero and zero divisors require a guard", () => {
  for (const [a, b] of [
    [-17n, 5n],
    [17n, -5n],
    [-17n, -5n],
    [0n, -2n],
    [2n ** 79n, 17n],
  ]) {
    const d = make("a:bigint,b:bigint", "a/b", "result===" + a / b + "n", "a===" + a + "n&&b===" + b + "n");
    expect(check(d).checks[1].kind).toBe("returns");
    expect(
      check(make("a:bigint,b:bigint", "a%b", "result===" + (a % b) + "n", "a===" + a + "n&&b===" + b + "n"))
        .claims,
    ).toBe(1);
  }
  expect(fail(make("n:bigint", "12n%n", "true")).model?.n).toBe("0n");
  expect(check(make("n:bigint", "n===0n ? 0n : n/n", "result===0n||result===1n")).claims).toBe(1);
  expect(fail(make("n:bigint", "n%3n", "result>=0n", "n===-1n")).model?.result).toBe("-1n");
  expect(() => make("n:bigint", "n+1", "true")).toThrow();
});
test("optional parameters, defaults, strict nullish behavior and union narrowing", () => {
  for (const [arg, body, post] of [
    ["s?:string", "s?.length??0", "result>=0"],
    ["v:number|null=2", "v??1", "v!==null||result===1"],
    ["t:'cat'|'dog'", "t==='cat'", "result||t==='dog'"],
    ["flag:boolean=false", "!flag", "result!==flag"],
    ["x:number|string", "typeof x==='string'?x.length:x", "typeof x!=='string'||result>=0"],
    ["x:null", "x", "Object.is(result,null)"],
    ["x:undefined", "x", "result===undefined"],
    ["x?:boolean", "x??true", "x!==false||!result"],
    ["x:string|undefined", "x||'fallback'", "result!==''"],
  ])
    expect(check(make(arg, body, post)).claims).toBe(1);
  expect(fail(make("n?:number", "n??2", "result===2", "Object.is(n,0)")).model?.result).toBe("0");
  expect(fail(make("n:number|null=2", "n", "result!==null", "n===null")).model?.result).toBe("null");
  expect(
    check(make("x:Local", "x", "result==='a'||result==='b'", "true", "type Local='a'|'b';")).claims,
  ).toBe(1);
  expect(
    fail(parse("x.js", "/** @ensures typeof result==='number' */\nfunction js(x=0){return x;}")[0]).query
      .kind,
  ).toBe("ensures");
}, 30000);
test("opaque identity, type guards, truthiness, mixed returns and type erasure", () => {
  for (const [body, post] of [
    ["x", "Object.is(x,result)"],
    ["typeof x==='object'", "x!==null||result"],
    ["!x", "x!==''||result"],
    ["!!x", "!Array.isArray(x)||result"],
    ["typeof x", "!Array.isArray(x)||result==='object'"],
    ["Array.isArray(x)", "!result||x!==null"],
    ["Number.isInteger(x)", "!result||typeof x==='number'"],
    ["typeof x==='number'?x:0", "typeof result==='number'"],
    ["typeof x==='string'?x:false", "typeof result==='string'||result===false"],
    ["(x as any)! satisfies unknown", "Object.is(x,result)"],
  ])
    expect(check(make("x:unknown", body, post)).claims).toBe(1);
  expect(fail(make("x:unknown", "x===x", "result")).model?.x).toBe("NaN");
  expect(fail(make("x:unknown", "x as number", "typeof result==='number'", "x===false")).model?.result).toBe(
    "false",
  );
  expect(fail(make("x:unknown", "typeof x==='object'", "!result||x!==null")).model?.x).toBe("null");
  for (const term of ["(x as number)+1", "x!.length", "x==2", "x as never as number + 2", "x?.prop"])
    expect(() => make("x:unknown", term, "true")).toThrow();
}, 30000);
test("closed callbacks, generic functions, object methods and receiver-independent class members", () => {
  const text = `class Ops{
 /** @ensures result>=0||Number.isNaN(x) */
 size(x:number){return Math.abs(x);}
 /** @ensures result!==x */
 flip=(x:boolean)=>!x;
 }
 const o={
 /** @ensures result>=0 */
 size(s:string){return s.length;}
 };
 function wrap(state:number){
 /** @ensures Object.is(x,result) */
 function id<T>(x:T){return x;}
 return [1,2].map(
 /** @ensures Object.is(result,x) */
 (x:number)=>x
 );
 }
 /** @ensures result>=0||Number.isNaN(x) */
 export default function<T extends number>(x:T){return Math.abs(x);}
 `;
  const defs = parse("app.ts", text);
  expect(defs).toHaveLength(6);
  expect(defs.map((d) => check(d).claims)).toEqual([1, 1, 1, 1, 1, 1]);
  for (const bad of [
    text.replace("return Math.abs(x);", "return this.k;"),
    text.replace("return x;", "return state;"),
    text.replace("class Ops", "@decorator class Ops"),
    text.replace("size(x:number)", "@decorate size(x:number)"),
  ])
    expect(() => parse("bad.ts", bad)).toThrow();
});
