import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "../src/parse.ts";
import { check, Refuted } from "../src/check.ts";
import { raiseWitness } from "../src/witness.ts";

test("TS 0.8 bool is opt-in, never inferred over a named type", () => {
  const code = readFileSync("examples/ts08/invert.ts", "utf8");
  expect(() => parse("input.ts", code)).toThrow(/legacy-bool/);
  const options = { legacyBool: true };
  const [d] = parse("input.ts", code, new Map(), options);
  expect(check(d).checks[1].verdict).toBe("unsat");
  expect(() => parse("input.ts", "type bool = string;\n" + code, new Map(), options)).toThrow(/legacy-bool/);
  const bad = code.replace("return !flag", "return flag");
  expect(() => check(parse("input.ts", bad, new Map(), options)[0])).toThrow(Refuted);
});
test("return placeholder does not capture a real local named result", () => {
  const code =
    "/** @ensures Object.is(result,x) */\nfunction identity(x:number){const result=x;return result;}";
  expect(check(parse("x.ts", code)[0]).claims).toBe(1);
});
test("imports are explicit, initialized numeric values and cannot mask hoisted bindings", () => {
  const prefix = "import { n as value } from './constants.ts';\n/** @ensures result === 2 */\nfunction f(){";
  const file = resolve("constants.ts"),
    inc = new Map([[file, "export const n = 2;"]]);
  expect(() => parse("x.ts", prefix + "return value;}")).toThrow(/include/);
  const d = parse("x.ts", prefix + "return value;}", inc)[0];
  expect(check(d).constants[0].value).toBe(2);
  expect(() => parse("x.ts", prefix + "return value; var value=1;}", inc)).toThrow();
  expect(() =>
    parse("x.ts", prefix + "return value;}", new Map([[file, "export const n = getter();"]])),
  ).toThrow();
  expect(() =>
    parse("x.ts", "/** @ensures result === 1 */\nfunction f(x:number){return x; function x(){}}"),
  ).toThrow();
});
test("witness update is saturated and monotone at the safe integer limit", () => {
  const limit = Number.MAX_SAFE_INTEGER;
  for (const from of [0, 1, limit - 1, limit])
    for (const lower of [0, 1, limit - 1, limit])
      for (const gap of [0, 1]) {
        const result = raiseWitness(from, lower, gap);
        expect(result).toBe(Math.min(limit, Math.max(from, lower + gap)));
      }
});
test("CI detects deleted claims, including with old declaration syntax", () => {
  for (const flags of [["--expect", "2"], ["--expect-claims", "3"], ["--native"]]) {
    const file = flags[0] === "--native" ? "examples/finite.ts" : "examples/older.ts";
    const p = Bun.spawnSync([process.execPath, "src/cli.ts", "check", file, "--json", ...flags]);
    expect(p.exitCode).toBe(1);
    expect(JSON.parse(p.stdout.toString()).error).toMatch(/mismatched|needs explicit/);
  }
});

test("an old internal module cannot capture a same-name top-level numeric import", () => {
  const file = resolve("values.ts");
  const includes = new Map([[file, "export const limit = 2;"]]);
  const code =
    "import {limit} from './values.ts';\nmodule Old { const limit = 1;\n" +
    "/** @ensures result === 2 */\nexport function value(){return limit;} }";
  expect(() => parse("app.ts", code, includes)).toThrow(/Shadowed numeric import/);
});
test("CR-only sources work and malformed trailing contract tags fail", () => {
  const code = "/**\r * @requires n > 0\r * @ensures result > 0\r */\rfunction f(n:number){return n;}";
  expect(check(parse("app.ts", code)[0]).claims).toBe(1);
  expect(() => parse("app.ts", code.replace("result > 0", "result > 0 @"))).toThrow(/Malformed tag/);
});

test("a JS declaration must keep its original parameter types visible to TypeScript", () => {
  const docs = "/** @param {number} x */\n";
  const proof = "/** @ensures Object.is(result,x) */\n";
  const body = "function same(x){return x;}";
  expect(() => parse("input.js", docs + proof + body)).toThrow(/original JSDoc/);
  expect(check(parse("input.js", proof + docs + body)[0]).claims).toBe(1);
});

test("JSDoc optional arguments include undefined, even with a documented default", () => {
  const spec = "/** @ensures typeof result === 'number' */\n";
  const documented = ["{number} [x]", "{number} [x=3]", "{number=} x", "[x] {number}"];
  for (const declaration of documented) {
    const prefix = spec + "/** @param " + declaration + " */\n";
    for (const [path, body] of [
      ["a.js", "function same(x){return x;}"],
      ["a.mjs", "export const same = x => x;"],
      ["a.cjs", "const same = function(x){return x;};"],
      ["a.jsx", "function same(x){return x;}"],
    ]) {
      const d = parse(path, prefix + body)[0];
      expect(d.params[0].kinds).toEqual(["number", "undefined"]);
      expect(() => check(d)).toThrow(/x=undefined/);
      expect(
        check(
          parse(path, prefix + body.replace("return x;", "return x ?? 3;").replace("=> x;", "=> x ?? 3;"))[0],
        ).claims,
      ).toBe(1);
    }
    expect(check(parse("a.js", prefix + "function same(x=3){return x;}")[0]).claims).toBe(1);
  }
  // TS annotations take precedence over JSDoc parameter tags in TS.
  expect(
    check(parse("a.ts", spec + "/** @param {number} [x] */\nfunction f(x:number){return x;}")[0]).claims,
  ).toBe(1);
});
