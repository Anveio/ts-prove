import { test, expect } from "bun:test";
import { parse } from "../src/parse.ts";
import { check } from "../src/check.ts";

const number = (n: number) => (Object.is(n, -0) ? "(-0)" : "(" + String(n) + ")");
const values = [
  0,
  -0,
  1,
  -1,
  0.2,
  0.9,
  Number.MIN_VALUE,
  -Number.MIN_VALUE,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  Number.MAX_SAFE_INTEGER,
  2 ** 53,
  Infinity,
  -Infinity,
  NaN,
];

test("constant operations agree with the Bun runtime across edge cases", () => {
  let count = 0;
  for (const [i, a] of values.entries()) {
    const predicates: string[] = [];
    const x = number(a);
    const same = (expr: string, expected: number) =>
      predicates.push("Object.is((" + expr + ")," + number(expected) + ")");
    for (const b of [values[(i + 1) % values.length], 0, -0, 0.5, Infinity, NaN]) {
      const y = number(b);
      same(x + "+" + y, a + b);
      same(x + "-" + y, a - b);
      same(x + "*" + y, a * b);
      same(x + "/" + y, a / b);
      same("Math.min(" + x + "," + y + ")", Math.min(a, b));
      same("Math.max(" + x + "," + y + ")", Math.max(a, b));
      predicates.push("(" + x + "===" + y + ")===" + String(a === b));
      predicates.push("(" + x + "<" + y + ")===" + String(a < b));
    }
    for (const fn of ["trunc", "abs", "floor", "ceil"] as const)
      same("Math." + fn + "(" + x + ")", Math[fn](a));
    for (const fn of ["isFinite", "isSafeInteger", "isInteger", "isNaN"] as const)
      predicates.push("Number." + fn + "(" + x + ")===" + String(Number[fn](a)));
    const src = "/** @ensures result */\nfunction runtime(){ return " + predicates.join(" && ") + "; }";
    expect(check(parse("runtime.ts", src)[0]).checks[1].verdict).toBe("unsat");
    count += predicates.length;
  }
  expect(count).toBe(840);
}, 30000);
