import { test, expect } from "bun:test";
import { parse } from "../src/parse.ts";
import { check, Refuted } from "../src/check.ts";
const fn = (code: string, post: string, pre = "true", arg = "n:number", unroll = 8) =>
  parse(
    "fn.ts",
    "/** @requires " + pre + " @ensures " + post + " */\nfunction f(" + arg + "){" + code + "}",
    new Map(),
    { unroll },
  )[0];
function fail(d: ReturnType<typeof fn>) {
  try {
    check(d);
  } catch (e) {
    if (e instanceof Refuted) return e;
    throw e;
  }
  throw Error("Expected a concrete refutation");
}
test("the iteration bound is a proof obligation, including at zero iterations", () => {
  const body = "let count=0;for(let i=0;i<n;i++){count++;} return count;";
  expect(check(fn(body, "result>=0 && result<=8", "n<=8")).checks.map((c) => c.kind)).toEqual([
    "domain",
    "bound",
    "ensures",
  ]);
  const r = fail(fn(body, "result<=8", "n===9"));
  expect(r.query.kind).toBe("bound");
  expect(r.model).toEqual({ n: "9" });
  expect(check(fn(body, "result===0", "n<=0", undefined, 0)).claims).toBe(1);
  expect(fail(fn(body, "true", "n===1", undefined, 0)).query.kind).toBe("bound");
  expect(fail(fn("while(n>0){n=1;}return n;", "true", "n>0")).query.kind).toBe("bound");
}, 30000);
test("loops, early exits and scope restoration", () => {
  const body =
    "let s=0;for(let i=0;i<6;++i){if(i===1) continue;if(i===4) break;let delta=i;s+=delta;}return s;";
  expect(check(fn(body, "result===5")).claims).toBe(1);
  expect(fail(fn(body.replace("===4", "===3"), "result===5")).query.kind).toBe("ensures");
  expect(check(fn("let k=2;do{k--;}while(k>0); return k;", "result===0")).claims).toBe(1);
  expect(fail(fn("do{ return n; }while(false);return n;", "true", "true", undefined, 0)).query.kind).toBe(
    "bound",
  );
  expect(check(fn("let i=0;while(i<4){++i;if(i===2)return i;}return 42;", "result===2")).claims).toBe(1);
});
test("pre-state of parameters survives local assignments and branches", () => {
  const body = "let k=1, m=2;if(n>10){const t=m; n=t;}else{n=k;} return n;";
  expect(check(fn(body, "n>10 ? result===2 : result===1")).claims).toBe(1);
  expect(fail(fn(body, "result===n", "n===3")).model).toEqual({ n: "3", result: "1" });
  expect(check(fn("let z=1;z<<=2; z|=1;z^=2;z+=1;z>>>=1;return z;", "result===4")).claims).toBe(1);
});
test("switch strict comparisons, middle default, fallthrough, break", () => {
  const text =
    "let y=0; switch(n){ case 'a': y=1;break; default:y=2; case 'b':y+=1;break;case 'c':case 'd':return 5;} return y;";
  const post = "n==='c'||n==='d'?result===5:n==='a'||n==='b'?result===1:result===3";
  expect(check(fn(text, post, "true", "n:unknown")).claims).toBe(1);
  expect(fail(fn(text.replace("y=2;", "y=2;break;"), post, "n==='other'", "n:string")).query.kind).toBe(
    "ensures",
  );
  expect(check(fn("switch(n){case NaN:return 1;default:return 0;}", "result===0")).claims).toBe(1);
});
test("a fallthrough returns undefined and a reachable throw still fails", () => {
  expect(check(fn("if(n>0)return 1;", "n>0?result===1:result===undefined")).claims).toBe(1);
  expect(fail(fn("while (n>0){throw 0;}", "true")).query.kind).toBe("returns");
});
test("no proof when scope, side effects, or initializers are unsupported", () => {
  for (const code of [
    "const a=n;a++;return a;",
    "let a=n; if(n){let a=0;}return a;",
    "if(n>0){var b=3;}return b;",
    "for(;;){let i=1;break;}return i;",
    "let k=0;k **= 2;return k;",
    "let k=0;return k++;",
    "switch (n){case 0:let x=1;return x;}return 2;",
    "outer:for(;;){break outer;} return n;",
    "try{return n;}finally{throw 1;}",
  ])
    expect(() => fn(code, "true")).toThrow();
});
test("real contract markers survive CRLF, orphan checks ignore source literals", () => {
  const source =
    'const text="@requires broken"; const re=/@ensures/; const sample=`@ensures ${text}`;\r\n' +
    '/** @ensures result === "@ensures" */\r\nfunction literal(){return "@ensures";}';
  expect(check(parse("file.ts", source)[0]).claims).toBe(1);
  for (const extra of [
    "\n// @requires n>0",
    "\n/* @ensures true */",
    "\n/** @ensurs false */",
    "\nfunction g(){/* @ensures true */return 0;}",
  ]) {
    expect(() => parse("file.ts", source + extra)).toThrow(/Misplaced|unknown contract/);
  }
});
