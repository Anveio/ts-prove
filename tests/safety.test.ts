import { test, expect } from "bun:test";
import { parse } from "../src/parse.ts";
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

import { scanText, summary } from "../src/scan.ts";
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
