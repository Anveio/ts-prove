import { test, expect } from "bun:test";
import { parse } from "../src/parse.ts";
import { scanText, summary } from "../src/scan.ts";
import { check, Refuted } from "../src/check.ts";
test("declarations with an implicit disposal effect are not ordinary bindings", () => {
  // The use of any is deliberate. This passes tsc and still throws at runtime.
  function resource() {
    const handle: any = 1;
    using disposable = handle;
    return 1;
  }
  expect(resource).toThrow(TypeError);
  for (const decl of ["using", "await using"]) {
    expect(() =>
      parse(
        "resource.ts",
        "/** @ensures result === 1 */\nfunction f(){const h:any=1;" + decl + " d=h; return 1;}",
      ),
    ).toThrow(/disposal|parse error/);
    expect(() => parse("resource.ts", "/** @ensures result === 1 */\n" + decl + " f=()=>1;")).toThrow(
      /disposal|parse error/,
    );
  }
});

test("scan distinguishes parsed files, candidate bodies and unsupported bodies", () => {
  const totals = summary();
  const file = scanText(
    "input.ts",
    "function id(n:number){return n;} function load(x:unknown){return fetch('/')}",
    totals,
  );
  expect(totals.bodies).toBe(2);
  expect(totals.candidates).toBe(1);
  expect(file.rows[1].reason).not.toBe("");
  expect(scanText("error.ts", "const a=;", totals).error).toBeDefined();
  expect(totals.parseFailures).toBe(1);
  expect(() => parse("input.ts", "function id(n:number){return n;}")).toThrow(/no contracts/);
});

test("recognize slashes inside contract strings but disallow comments in predicates", () => {
  const text =
    "/** @ensures result.startsWith('https://') */\nfunction home(){return 'https://local.invalid';}";
  expect(parse("url.ts", text)[0].ensures.length).toBe(1);
  expect(() => parse("url.ts", text.replace("result.startsWith", "true // result.startsWith"))).toThrow(
    /comments/,
  );
});
test("a generic method cannot narrow class fields by shadowing a class type parameter", () => {
  const text = `class C<T> { v:T;
 /** @requires plainData(this) @ensures typeof result==='number' */
 read<T extends number>(){return this.v;} }`;
  expect(parse("x.ts", text)[0].body.sort).toBe("unknown");
});

test("a contextual parameter default cannot restrict other input values", () => {
  const f: (x?: number | string) => unknown = (x = 1) => x;
  expect(f("a")).toBe("a");
  for (const src of [
    "const f:(x?:number|string)=>unknown=(x=1)=>x;",
    "const f:(x?:number|string)=>unknown=function(x=1){return x;};",
    "/** @param {number} x */\nconst f:(x?:number|string)=>unknown=(x=1)=>x;",
  ]) {
    const text = "/** @ensures typeof result==='number' */\n" + src;
    expect(() => check(parse("typed.ts", text)[0])).toThrow(Refuted);
  }
  const callback =
    "const g:Array<string|number>=[];g.map(/** @ensures typeof result==='number' */ (x=1)=>x);";
  expect(() => check(parse("context.ts", callback)[0])).toThrow(Refuted);
  const method =
    "const o:{f:(x?:number|string)=>unknown}={ /** @ensures typeof result==='number' */ f(x=1){return x;} };";
  expect(() => check(parse("context.ts", method)[0])).toThrow(Refuted);
});

test("empty and elided destructuring still checks the source and its iterator", () => {
  const f = (v: any) => {
    const {} = v;
    return 1;
  };
  const g = (v: any) => {
    const [] = v;
    return 1;
  };
  const h = (v: any) => {
    const [,] = v;
    return 1;
  };
  expect(() => f(null)).toThrow(TypeError);
  expect(() => f(undefined)).toThrow(TypeError);
  expect(() => g({})).toThrow(TypeError);
  expect(() => h({})).toThrow(TypeError);
  for (const code of [
    "const {}=null as any",
    "const {}=void 0 as any",
    "const []={} as any",
    "const [,]={} as any",
    "const []=x?[]:{} as any",
    "const {}=x?null:{} as any",
  ]) {
    expect(() =>
      parse("empty.ts", "/** @ensures result===1 */ function f(x:boolean){" + code + ";return 1;}"),
    ).toThrow(/bindings require/);
  }
  const yes =
    "/** @ensures result===1 */ function f(x:boolean){const {}={};const []=x?[1]:[];const [,]=[] as any;return 1;}";
  expect(check(parse("empty.ts", yes)[0]).claims).toBe(1);
  const no = "/** @requires plainData($arg0) @ensures result===1 */ function f([]:{}){return 1;}";
  expect(() => parse("empty.ts", no)).toThrow(/Array bindings/);
});
