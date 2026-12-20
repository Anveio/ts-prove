import { expect, test } from "bun:test";
import { parse } from "../src/parse.ts";
import { check, Refuted } from "../src/check.ts";

const js = (x: number) => (Object.is(x, -0) ? "(-0)" : "(" + String(x) + ")");
test("bitwise conversion, remainder and rounding agree with actual JS edge cases", () => {
  const values = [
    0,
    -0,
    1,
    -1,
    2.5,
    3.5,
    -1.5,
    -2.5,
    0.49999999999999994,
    -0.5000000000000001,
    0.5,
    -0.5,
    31.9,
    32.7,
    -33.1,
    2 ** 31,
    2 ** 32 - 1,
    2 ** 32 + 1,
    -(2 ** 32 + 3),
    2 ** 53 - 1,
    2 ** 83 + 2 ** 31,
    2 ** 84,
    Number.MAX_VALUE,
    Number.MIN_VALUE,
    -Number.MIN_VALUE,
    NaN,
    Infinity,
    -Infinity,
  ];
  let cases = 0;
  for (const [i, a] of values.entries()) {
    const x = js(a),
      clauses: string[] = [];
    const same = (source: string, expected: number) => {
      cases++;
      clauses.push("Object.is((" + source + ")," + js(expected) + ")");
    };
    for (const b of [values[(i + 3) % values.length], -1, 2.7, 0, Infinity]) {
      const y = js(b);
      same(x + "%" + y, a % b);
      same(x + "&" + y, a & b);
      same(x + "|" + y, a | b);
      same(x + "^" + y, a ^ b);
      same(x + "<<" + y, a << b);
      same(x + ">>" + y, a >> b);
      same(x + ">>>" + y, a >>> b);
      same("Math.imul(" + x + "," + y + ")", Math.imul(a, b));
    }
    same("~" + x, ~a);
    for (const fn of ["clz32", "round", "sign", "fround"] as const)
      same("Math." + fn + "(" + x + ")", Math[fn](a));
    const code = "/** @ensures result */\nfunction t(){return " + clauses.join(" && ") + ";}";
    expect(check(parse("t.ts", code)[0]).checks[1].verdict).toBe("unsat");
  }
  expect(cases).toBe(1260);
}, 60000);
test("unsigned conversion is bounded and a signed shift falsifies it", () => {
  const source =
    "/** @ensures result >= 0 && result <= 4294967295 */\nfunction convert(n:number){return n >>> 0;}";
  expect(check(parse("x.ts", source)[0]).claims).toBe(1);
  expect(() => check(parse("x.ts", source.replace(">>>", ">>"))[0])).toThrow(Refuted);
}, 20000);
test("assertions have no runtime effect and never introduce a proof assumption", () => {
  const code = "/** @ensures result > 0 */\nfunction f(n:number){return ((n!) as 1) satisfies number;}";
  expect(() => check(parse("x.ts", code)[0])).toThrow(Refuted);
});
