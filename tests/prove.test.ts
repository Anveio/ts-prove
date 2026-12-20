import { describe, test, expect } from "bun:test";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, hash } from "../src/parse.ts";
import { check, Refuted, writeBundle, report } from "../src/check.ts";
import { header, lower } from "../src/natural.ts";
import { checkAnTT, solve } from "../src/provers.ts";
const def = (s: string) => parse("input.ts", s)[0];
const example = (f: string) => def(readFileSync("examples/" + f + ".ts", "utf8"));
const wrap = (body: string, tags: string) =>
  "/** " + tags + " */\nexport function test(x: number) { " + body + " }";
function refute(code: string) {
  try {
    check(def(code));
  } catch (e) {
    if (e instanceof Refuted) return e;
    throw e;
  }
  throw Error("Expected a refutation");
}
describe("ordinary TypeScript", () => {
  test("older var initializer and numeric local", () => {
    const r = check(example("older"));
    expect(r.anttDeclarations).toBeGreaterThan(0);
    expect(r.native?.paths).toBe(2);
  });
  test("JSDoc on an arrow and a single-line contract", () => {
    const r = check(
      def("/** @requires x < 0 @ensures result > 0 */\nexport const distance = (x:number) => -x;"),
    );
    expect(r.checks.map((c) => c.verdict)).toEqual(["sat", "unsat"]);
  });
  test("two different names in an internal module", () => {
    const ds = parse(
      "vintage.ts",
      "module M {\r\n" +
        wrap("return x;", "@ensures Object.is(result, x)") +
        "\r\n" +
        wrap("return x+1;", "@ensures result >= x").replace("function test", "function other") +
        "\r\n}",
    );
    expect(ds.map((d) => d.name)).toEqual(["M.test", "M.other"]);
  });
  test("guarded throws and complete branches", () => {
    const code = "if (x < 0) throw new Error(); if (x > 2) return 2; return x;";
    expect(check(def(wrap(code, "@requires x >= 0 @ensures result <= 2"))).checks[1].kind).toBe("returns");
    expect(refute(wrap(code, "@requires x < 0 @ensures result <= 2")).query.kind).toBe("returns");
    expect(check(example("finite")).claims).toBe(3);
  });
  test("empty domain is a failure", () => {
    expect(refute(wrap("return 0;", "@requires x < 0 && x > 0 @ensures result > 5")).query.kind).toBe(
      "domain",
    );
  });
  test("program injection and unsupported constructs fail before solving", () => {
    for (const text of [
      "",
      "function plain(x:number){return x;}",
      "/** @ensures result > 0 */",
      wrap("return x;", "@requires x >= 0"),
      wrap("return x;", "@ensures result > 0); alert(1); (true"),
      wrap("while (true) {}", "@ensures result > 0"),
      wrap("return (x as any).foo();", "@ensures result >= 0"),
      wrap("return Math.random();", "@ensures result >= 0"),
      wrap("return x++;", "@ensures result > 0"),
      wrap("return x;", "@ensures result >= 0 @ensurs result <= 10"),
      wrap("return x;", "@ensures result == x"),
      wrap("return x;", "@ensures result === free"),
      "const Math = {};\n" + wrap("return Math.max(0,x);", "@ensures result >= 0"),
      wrap("if (x > 0) return x;", "@ensures result > 0"),
      "/** @ensures result */\nconst f=(x:unknown)=>x>0;",
      "/** @ensures result >= 0 */\nasync function g(){return 0;}",
    ]) {
      expect(() => def(text)).toThrow();
    }
  });
});
describe("IEEE 754", () => {
  test("subtraction and addition cannot be freely cancelled", () => {
    const error = refute(readFileSync("examples/rounding.ts", "utf8"));
    expect(error.model).toEqual({ first: "0.2", end: "0.9", result: String(0.9 - 0.2) });
    expect(0.2 + (0.9 - 0.2)).not.toBe(0.9);
  });
  test("NaN and infinities are separate", () => {
    const c = refute(wrap("return x;", "@requires Number.isNaN(x) @ensures result === x"));
    expect(c.model?.x).toBe("NaN");
    expect(
      refute(wrap("return x * x;", "@requires x === 1e308 @ensures Number.isFinite(result)")).model?.result,
    ).toBe("Infinity");
    expect(check(def(wrap("return x;", "@ensures Object.is(result, x)"))).checks[1].verdict).toBe("unsat");
  });
  test("division, signed zero ties, subnormals, rounding", () => {
    for (const [term, post] of [
      ["1 / -0", "result === -Infinity"],
      ["Math.min(0, -0)", "Object.is(result, -0)"],
      ["Math.max(-0, 0)", "Object.is(result, 0)"],
      ["Math.max(1, NaN)", "Number.isNaN(result)"],
      ["Math.ceil(-0.3)", "Object.is(result, -0)"],
      ["Math.trunc(-0.2)", "Object.is(result, -0)"],
      ["Math.floor(-0.2)", "result === -1"],
      ["5e-324 / 2", "Object.is(result, 0)"],
    ])
      expect(check(def(wrap("return " + term + ";", "@ensures " + post))).claims).toBe(1);
  });
  test("unsigned domains retain both zeros", () => {
    const bad = refute(wrap("return x;", "@requires u32(x) @ensures !Object.is(result, -0)"));
    expect(bad.model?.x).toBe("-0");
  });
  test("unknown parameters are only narrowed after a typeof guard", () => {
    const source =
      "/** @ensures !result || Number.isFinite(x) */\nconst ok=(x:unknown)=>typeof x==='number'&&x>=0;";
    expect(refute(source).model).toEqual({ x: "Infinity", result: "true" });
  });
});
describe("proof accounting", () => {
  test("proof terms come from bodies and a one-token edit is rejected", () => {
    const good = example("legacy");
    const proof = header + lower(good).proof;
    expect(checkAnTT(proof)).toBeGreaterThan(0);
    const bad = readFileSync("examples/legacy.ts", "utf8").replace("end - first", "end - first - 1");
    expect(refute(bad).query.kind).toBe("ensures");
    expect(() => checkAnTT(header + lower(def(bad)).proof)).toThrow(/rejected/);
  }, 30000);
  test("even a true postcondition cannot excuse a native overflow", () => {
    const text = wrap("return x + 1;", "@requires u32(x) @ensures result >= 0");
    expect(() => checkAnTT(header + lower(def(text)).proof)).toThrow(/rejected/);
  });
  test("big exact integers use a separate range guard in u64", () => {
    const d = def(wrap("return x;", "@requires index53(x) @ensures result === x"));
    const checked = check(d);
    expect(checked.native?.rattle).toContain("requires { x0 ≤ 9007199254740991 }");
    expect(checked.anttDeclarations).toBeGreaterThan(0);
  });
  test("native coverage is opt-in for general numbers, never silently skipped when required", () => {
    expect(() => check(example("finite"), 0, { requireRattle: true })).toThrow(/Rattle/);
    expect(() => solve("(check-sat)\n(check-sat)\n")).toThrow();
    expect(() => solve("definitely not valid SMT")).toThrow();
  });
  test("emit-only output is labelled and cannot mix with stale proofs", () => {
    const folder = mkdtempSync(join(tmpdir(), "proof-artifacts-"));
    try {
      const results = [check(example("legacy"), 0, { emitOnly: true })];
      expect(report(results).functions[0].status).toBe("generated");
      writeBundle(folder, results);
      const manifest = report(results);
      expect(manifest.nativeFiles.length).toBe(3);
      for (const item of [...manifest.nativeFiles, ...manifest.functions[0].obligations]) {
        expect(hash(readFileSync(join(folder, item.file), "utf8"))).toBe(item.sha256);
      }
      expect(readFileSync(join(folder, "main.rt"), "utf8")).toContain("(x1 - x0)");
      expect(() => writeBundle(folder, results)).toThrow();
      writeFileSync(join(folder, "bad.ts"), "export function f(){}");
      const r = Bun.spawnSync([process.execPath, "src/cli.ts", "check", join(folder, "bad.ts"), "--json"]);
      expect(r.exitCode).toBe(1);
      expect(JSON.parse(r.stdout.toString()).error).toContain("no contracts");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
