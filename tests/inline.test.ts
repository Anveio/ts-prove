import { test, expect } from "bun:test";
import { check, Refuted } from "../src/check.ts";
import { parse } from "../src/parse.ts";
const read = (s: string) => parse("body.ts", s)[0];
test("Ky-style helper composition depends on both implementations", () => {
  const text = `const isObject=(x:unknown)=>x!==null&&typeof x==='object';
 /** @ensures !result||(!Array.isArray(x)&&x!==null&&typeof x==='object') */
 const record=(x:unknown)=>isObject(x)&&!Array.isArray(x);`;
  expect(check(read(text)).claims).toBe(1);
  expect(() => check(read(text.replace("x!==null&&typeof", "typeof")))).toThrow(Refuted);
  expect(() => check(read(text.replace("isObject(x)&&!", "isObject(x)&&")))).toThrow(Refuted);
});
test("immutable helpers propagate preconditions, return obligations and constants", () => {
  const text = `const step=3;
 const div=(x:bigint,y:bigint)=>x/y;
 /** @ensures result===3 */
 function f(n:bigint){const k=div(4n,n);return step;}`;
  expect(() => check(read(text))).toThrow(/normal return/);
  expect(check(read(text.replace("@ensures", "@requires n!==0n @ensures"))).claims).toBe(1);
  const literal = `const onlyOne=(x:1)=>x;
 /** @ensures true */
 function f(x:number){return onlyOne(x);}`;
  expect(() => check(read(literal))).toThrow(/normal return/);
  expect(() => read(text.replace("const div", "let div"))).toThrow();
  expect(() => read(text.replace("x/y", "div(x,y)"))).toThrow(/Cyclic/);
  expect(() => read(text.replace("n:bigint", "n:bigint,div:any"))).toThrow(/Shadowed/);
});
test("native paths cover equality, boolean combinations and exact numeric helpers", () => {
  for (const [body, post] of [
    ["x===y?x:y", "result===y"],
    ["x!==y?y:x", "result===y"],
    ["x<y||x===y?x:y", "result<=y&&result<=x"],
    ["x>=y&&x!==y?x:y", "result>=x&&result>=y"],
    ["Math.sign(x)", "result<=1"],
    ["Math.round(x)", "result===x"],
  ]) {
    const src =
      "/** @requires u32(x)&&u32(y) @ensures " +
      post +
      " */\nfunction f(x:number,y:number){return " +
      body +
      ";}";
    expect(check(read(src), 0, { requireRattle: true }).anttDeclarations).toBeGreaterThan(1);
  }
  const d = read("/** @requires u32(x) @ensures result===8 */\nfunction f(x:8){return x;}");
  expect(check(d).native?.rattle).toContain("requires { x0 ≡ 8 }");
}, 30000);
