import { test, expect } from "bun:test";
import ts from "ts-parser";
import { checkSignature } from "../src/signatures.ts";
import { parse, source } from "../src/parse.ts";
import { check, Refuted } from "../src/check.ts";
import { lengthPlan } from "../src/lengths.ts";
import { queries } from "../src/smt.ts";
import { solve } from "../src/provers.ts";
import { join } from "node:path";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";

function read(text: string) {
  const sf = source("guard.ts", text);
  const fn = sf.statements.find(ts.isFunctionDeclaration)!;
  return checkSignature(sf, fn);
}
test("both predicate directions are obligations, even when both fail", () => {
  const g = "function isNumber(x:unknown):x is number{return typeof x==='number';}";
  expect(read(g).status).toBe("verified");
  const reversed = read(g.replace("===", "!=="));
  expect(reversed.status).toBe("refuted");
  expect(reversed.checks?.filter((c) => c.model).map((c) => c.label)).toEqual(["whenTrue", "whenFalse"]);
  const narrowed = read(g.replace("';", "' && x>=0;"));
  expect(narrowed.checks?.at(-1)?.label).toBe("whenFalse");
  expect(narrowed.checks?.at(-1)?.model?.result).toBe("false");
  expect(read("function f(x:number|string):x is string{return typeof x==='string';}").status).toBe(
    "verified",
  );
  expect(read("function f(x:unknown):x is object{return typeof x==='object' && x!==null;}").status).toBe(
    "refuted",
  );
  expect(
    read(
      "function f(x:unknown):x is object{return (typeof x==='object' && x!==null)||typeof x==='function';}",
    ).status,
  ).toBe("verified");
});
test("automatic claims use the full declared domain without trusting casts or a restrictive comment", () => {
  expect(read("function f(x:unknown): string {return x as string;}").status).toBe("refuted");
  const wide = read("function f(x:A):string{return 'ok';}");
  expect(wide.status).toBe("verified");
  expect(wide.widened).toBe(true);
  expect(read("/** @requires x>=0 */ function f(x:number):x is number{return x>=0;}").status).toBe("refuted");
  expect(read("function f(x:unknown):string|false{return typeof x==='string'?x:false;}").status).toBe(
    "verified",
  );
  expect(read("function f(x:boolean):0|1{return x?1:0;}").status).toBe("verified");
  expect(read("function f(x:unknown):null|undefined{return undefined;}").status).toBe("verified");
  expect(read("function f(x:unknown):x is boolean{return 0 as any;}").checks?.at(-1)?.label).toBe("result");
  expect(
    read("function f(x:unknown):x is number{if(!x)throw 1;return typeof x==='number';}").checks?.at(-1)
      ?.label,
  ).toBe("returns");
  for (const code of [
    "function f(x:A):string{return x as string;}",
    "function f(x:unknown):x is A{return true;}",
    "function f(x:unknown):asserts x{if(!x) throw 1;}",
    "function f(x:unknown=1):x is number{return true;}",
    "function f(x:any):void{}",
    "function f(x:unknown):Record<string,unknown>{return {};}",
  ])
    expect(read(code).status).toBe("unsupported");
});
test("length-only counterexamples are compact and exact for content-insensitive code", () => {
  const g = read("function notice(x:unknown):x is string{return typeof x==='string'&&x.length<=8000;}");
  expect(g.checks?.at(-1)?.model?.x).toBe("<utf16 120 x 8001>");
  const max = read("function f(x:string):string{return 'a'+x;}");
  expect(max.checks?.at(-1)?.model?.x).toBe("<utf16 120 x 9007199254740991>");
  expect(max.checks?.at(-1)?.label).toBe("returns");
  const s = "/** @ensures result>=0 */ function f(x:string){return x.length;}";
  const d = parse("sample.ts", s)[0];
  expect(lengthPlan(d)?.witnessOnly).toBe(false);
  for (const mode of ["none", "exact"] as const)
    for (const q of queries(d, mode)) expect(solve(q.smt)).toBe(q.expect);
  const mixed = read(
    "function f(x:string|null,n:number):string{if(x===null)x='null';while(x.length<n)x=' '+x;return x;}",
  );
  expect(mixed.checks?.at(-1)?.label).toBe("bound");
});
test("content-sensitive properties never use a repeated-character sample as a proof", () => {
  // Every string consisting exclusively of 'a' of length one passes. Other
  // singletons refute the property, so the general domain must be consulted.
  const s = "/** @requires x.length===1 @ensures result */ function f(x:string){return x==='a';}";
  const d = parse("text.ts", s)[0];
  expect(lengthPlan(d)?.witnessOnly).toBe(true);
  expect(queries(d, "exact")[0].stringUnit).toBeUndefined();
  expect(() => check(d)).toThrow(Refuted);
  const c = read("function f(a:string,b:string):string{if(a===b&&a.endsWith(b))return a+' ';return a;}");
  expect(c.checks?.at(-1)?.model?.a).toBe("<utf16 120 x 9007199254740991>");
  const suffix = read("function f(a:string):string{return a.endsWith('$')?a+'/':a;}");
  expect(suffix.checks?.at(-1)?.model?.a).toBe("<utf16 36 x 9007199254740991>");
});
test("word and float multiplication uses a checked decision method including negative models", () => {
  const d = parse("bits.ts", "/** @ensures result===0 */ function f(x:number){return (x*2)|0;}")[0];
  try {
    check(d);
    throw Error("Expected a counterexample");
  } catch (e) {
    if (!(e instanceof Refuted)) throw e;
    expect(e.query.smt).toContain("check-sat-using");
    expect(e.model).toBeDefined();
    expect((Number(e.model!.x) * 2) | 0).toBe(Number(e.model!.result));
    expect(e.model!.result).not.toBe("0");
  }
}, 30000);
test("the CLI fails on missing, unsupported and refuted signatures", () => {
  for (const [src, pass] of [
    ["function f(x:unknown):x is number{return typeof x==='number';}", true],
    ["function f(x:unknown):x is number{return false;}", false],
    ["function f(x:unknown):x is T{return true;}", false],
    ["function f(x:unknown){return true;}", false],
  ] as const) {
    const tmp = join(import.meta.dirname, "../.cache", "guard-" + crypto.randomUUID() + ".ts");
    try {
      mkdirSync(join(import.meta.dirname, "../.cache"), { recursive: true });
      writeFileSync(tmp, src);
      const r = Bun.spawnSync([process.execPath, "src/cli.ts", "guards", tmp, "--json"]);
      expect(r.exitCode).toBe(pass ? 0 : 1);
      expect(JSON.parse(r.stdout.toString()).verified).toBe(pass ? 1 : 0);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
});
