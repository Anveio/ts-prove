// Executable compatibility table. All snippets are local and interpreted as
// source text. Every green row includes an inversion that must be refuted.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { parse } from "../src/parse.ts";
import { check, Refuted } from "../src/check.ts";

type Options = { legacyBool?: boolean; unroll?: number; file?: string; native?: boolean; include?: boolean };
type Probe = {
  group: string;
  name: string;
  code: string;
  post: string;
  pre: string;
  options: Options;
  reject?: RegExp;
  failure?: string;
};
const probes: Probe[] = [];
let group = "";
function ok(name: string, code: string, post: string, pre = "", options: Options = {}) {
  probes.push({ group, name, code, post, pre, options });
}
function refuse(name: string, code: string, why: RegExp, options: Options = {}, pre = "") {
  probes.push({ group, name, code, post: "true", pre, options, reject: why });
}
function fail(name: string, code: string, kind: string, post: string, pre = "", options: Options = {}) {
  probes.push({ group, name, code, post, pre, options, failure: kind });
}
function expression(params: string, body: string) {
  return "# function f(" + params + "){return " + body + ";}";
}
group = "Declarations and type syntax";
ok("Historical bool with explicit opt-in", expression("b:bool", "!b"), "result!==b", "", {
  legacyBool: true,
});
ok(
  "Module and exported function",
  "module M { # export function f(x:number){return x;} }",
  "Object.is(x,result)",
);
ok("Anonymous default export", "# export default function(x:string){return x.length;}", "result>=0");
ok("Generic identity", "# function f<T>(x:T){return x;}", "Object.is(x,result)");
ok(
  "Constrained generic arrow",
  "# const f=<T extends number>(x:T)=>Math.abs(x);",
  "Number.isNaN(x)||result>=0",
);
ok(
  "Literal union through an alias",
  "type Mode='on'|'off';\n# function f(m:Mode){return m==='on';}",
  "result===(m!=='off')",
);
ok(
  "Opaque mapped and conditional types",
  "type Box<T>={[P in keyof T]:T[P] extends number?boolean:string};\n# function f<T>(x:Box<T>){return x;}",
  "Object.is(result,x)",
);
ok(
  "Overload implementation",
  "function f(x:number):number;\n# function f(x:number){return Math.max(0,x);}",
  "Number.isNaN(x)||result>=0",
);
ok(
  "Type assertions and satisfies are erased",
  expression("x:unknown", "(x as string)! satisfies string"),
  "Object.is(result,x)",
);
ok("TypeScript inside TSX", "# const f=(x:boolean)=>!x;\nconst view=<main/>;", "result!==x", "", {
  file: "app.tsx",
});
ok("ES module syntax", "# export const f=(x:boolean)=>!x;", "result!==x", "", { file: "app.mts" });
ok("CommonJS source", "# function f(x:boolean){return !x;} export = f;", "result!==x", "", {
  file: "app.cts",
});
ok(
  "JavaScript with JSDoc",
  "# /** @param {number} x */\nfunction f(x){return Math.abs(x);}",
  "result>=0||Number.isNaN(x)",
  "",
  { file: "app.js" },
);
ok(
  "Optional JSDoc parameter with a runtime fallback",
  "# /** @param {number} [x] */\nfunction f(x){return x ?? 3;}",
  "typeof result === 'number' && (x !== undefined || result === 3)",
  "",
  { file: "app.js" },
);
ok("Closed arrow in a call", "const a=[1].map(# (n:number)=>n);", "Object.is(result,n)");
ok("Ordinary function expression", "# const f=function(x:number){return x;};", "Object.is(result,x)");
ok("Static class method", "class C{ # static f(b:boolean){return !b;} }", "result!==b");
ok("Class field arrow", "class C{ # f=(b:boolean)=>!b; }", "result!==b");
ok("Object method", "const obj={ # f(x:string){return x.length;} };", "result>=0");
ok(
  "Explicit relative numeric import",
  "import {bound as cap} from './limits.ts';\n# function f(){return cap;}",
  "result===32",
  "",
  { include: true },
);
ok(
  "Immutable local function composition",
  "const abs=(x:number)=>Math.abs(x);\n# function f(x:number){return abs(x);}",
  "result>=0||Number.isNaN(x)",
);

group = "Primitive values and predicates";
ok("Optional chaining and nullish coalescing", expression("s?:string", "s?.length??0"), "result>=0");
ok("Literal defaults preserve null", expression("x:number|null=5", "x??0"), "x!==null||result===0");
ok("Boolean short circuit and truthiness", expression("x:unknown", "x||'fallback'"), "!!result");
ok("Nullish equality", expression("x:unknown", "x==null"), "result===(x===null||x===undefined)");
ok(
  "Type guard with typeof and Number.isFinite",
  expression("x:unknown", "typeof x==='number'&&Number.isFinite(x)&&x>=0"),
  "!result||Number.isFinite(x)",
);
ok(
  "Array identity and null separation",
  expression("x:unknown", "Array.isArray(x)"),
  "!result||(x!==null&&typeof x==='object')",
);
ok("Signed zero and reciprocal", expression("x:number", "1/x"), "result===-Infinity", "Object.is(x,-0)");
ok("NaN versus strict equality", expression("x:number", "x!==x"), "result===Number.isNaN(x)");
ok("Subnormal underflow", expression("x:number", "x/2"), "Object.is(result,0)", "x===Number.MIN_VALUE");
ok(
  "Rounding ties at a negative half",
  expression("x:number", "Math.round(x)"),
  "Object.is(result,-0)",
  "x===-0.5",
);
ok("Min and max signed-zero tie", expression("", "Math.max(-0,Math.min(0,1))"), "Object.is(result,0)");
ok("Signed number remainder", expression("", "-5%3"), "result===-2");
ok(
  "Truncation, floor, ceiling and sign",
  expression("", "Math.sign(Math.trunc(-1.5))+Math.floor(2.5)+Math.ceil(2.5)"),
  "result===4",
);
ok(
  "Integer and safe-integer guards",
  expression("x:unknown", "Number.isSafeInteger(x)"),
  "!result||Number.isInteger(x)",
);
ok("Float32 rounding", expression("", "Math.fround(16777217)"), "result===16777216");
ok("Bit shifts, complement and masking", expression("x:number", "(~x>>>0)&255"), "result>=0&&result<=255");
ok("32-bit multiplication and leading zeros", expression("", "Math.clz32(Math.imul(-1,-1))"), "result===31");
ok("BigInt division and remainder", expression("x:bigint", "(x/3n)*3n+x%3n"), "result===x");
ok("UTF-16 code units", expression("", "'😀'.charAt(0)"), "result==='\\ud83d'");
ok(
  "String index returns undefined out of range",
  expression("s:string", "s[1]"),
  "result===undefined",
  "s.length===1",
);
ok("Negative relative string index", expression("s:string", "s.at(-1)"), "result==='b'", "s==='ab'");
ok("Code units and lone surrogates", expression("s:string", "s.charCodeAt(0)"), "result===55357", "s==='😀'");
ok(
  "Dynamic index truncation",
  expression("s:string,i:number", "s.charAt(i)"),
  "result==='a'",
  "s==='ab'&&i===0.5",
);
ok("Negative slice endpoints", expression("s:string", "s.slice(-3,-1)"), "result.length<=2");
ok("Substring exchanges endpoints", expression("s:string", "s.substring(2,1)"), "result==='b'", "s==='ab'");
ok(
  "Template with string and boolean parts",
  expression("b:boolean", "`enabled: ${b}`"),
  "result===(b?'enabled: true':'enabled: false')",
);
ok(
  "String concat with primitives",
  expression("s:string", "s.concat(':',true)"),
  "result.endsWith(':true')",
  "s.length<=20",
);
ok("Explicit Boolean conversion", expression("x:unknown", "Boolean(x)"), "result===!!x");
ok("Explicit Number conversion of boolean", expression("x:boolean", "Number(x)"), "result===(x?1:0)");
ok("Explicit string conversion of a literal", expression("", "String(1n)"), "result==='1'");
ok("String slice", expression("x:string", "x.slice(2,4)"), "result.length<=2");
ok(
  "String prefix, suffix and search",
  expression("x:string", "x.startsWith('a')||x.endsWith('a')"),
  "!result||x.includes('a')",
);
ok(
  "String concatenation with a length bound",
  expression("x:string", "x+'!'"),
  "result.endsWith('!')",
  "x.length<=8",
);

group = "Control flow and ordinary data";
ok("Parameter updates and entry values", "# function f(x:bigint){x+=1n;return x;}", "result>x");
ok(
  "Guarded throw and early return",
  "# function f(x:number){if(x<0)throw Error();return x;}",
  "result>=0",
  "x>=0",
);
ok("Fallthrough returns undefined", "# function f(b:boolean){if(b)return 42;}", "b||result===undefined");
ok(
  "Switch, fallthrough and break",
  "# function f(x:number){let r=0; switch(x){case 1: case 2:r=1;break;default:r=3;}return r;}",
  "result===1||result===3",
);
ok(
  "For loop with continue",
  "# function f(){let n=0;for(let i=0;i<4;i++){if(i===2)continue;n++;}return n;}",
  "result===3",
);
ok(
  "While loop with early break",
  "# function f(){let n=0;while(true){n++;if(n===3)break;}return n;}",
  "result===3",
);
ok("Do loop", "# function f(){let n=0;do{n++;}while(n<2);return n;}", "result===2");
ok(
  "Fixed tuples with destructuring",
  "# function f([a,b]:readonly [bigint,bigint]){return a>b?a:b;}",
  "result>=a&&result>=b",
  "dense($arg0)",
);
ok(
  "Plain interface and optional field",
  "interface Item{v?:bigint}\n# function f(p:Item){return p.v??0n;}",
  "p.v!==undefined||result===0n",
  "plainData(p)",
);
ok(
  "Record parameter renamed with default",
  "# function f({a:x=2}:{a?:number}){return x;}",
  "Object.is(result,x)",
  "plainData($arg0)",
);
ok(
  "Dense array index with guard",
  expression("a:readonly string[]", "a[0]"),
  "result===a[0]",
  "dense(a) @requires a.length>0",
);
ok(
  "Rest parameters and for-of",
  "# function f(...xs:bigint[]){let n=0n;for(const x of xs){n+=x;}return n;}",
  "xs.length!==2||result===xs[0]+xs[1]",
  "dense(xs) @requires xs.length<=3",
  { unroll: 3 },
);
ok(
  "Getter and explicit receiver",
  "class C{constructor(public x:number){} # get v(){return this.x;} }",
  "Object.is(this.x,result)",
  "plainData(this)",
);
ok(
  "Symbolic dense reads agree",
  expression("xs:number[],i:number", "xs[i]"),
  "Object.is(result,xs[i])",
  "dense(xs) @requires u32(i)&&i<xs.length",
);
ok(
  "Tuple selection",
  expression("pair:[number,boolean],i:number", "pair[i]"),
  "i!==1||typeof result==='boolean'",
  "dense(pair) @requires i===0||i===1",
);
ok(
  "Fresh records, arrays and aliases",
  "# function f(x:unknown){const a={x};return [a,a,{x}];}",
  "result[0]===result[1]&&result[1]!==result[2]&&Object.is(result[0].x,x)",
);
ok(
  "Fresh literal spread",
  "# function f(){const a={k:1};return {...a,list:[0,...[1,2]]};}",
  "result.k===1&&result.list.length===3",
);

group = "Unsigned Rattle translations";
ok(
  "Unsigned lower and upper bounds",
  expression("x:number", "Math.min(32,x)"),
  "result<=32&&result<=x",
  "u32(x)",
  { native: true },
);
ok(
  "Exact nonnegative subtraction",
  expression("x:number,y:number", "x-y"),
  "result<=x",
  "index53(x)&&index53(y)&&x>=y",
  { native: true },
);

group = "Obligations that must fail";
fail("Empty caller domain", expression("x:number", "x"), "domain", "true", "x>1&&x<0");
fail("Reachable throw", "# function f(x:number){if(x<0)throw Error();return x;}", "returns", "true");
fail("BigInt zero divisor", expression("x:bigint", "2n/x"), "returns", "true");
fail("Unproved loop limit", "# function f(x:number){let k=0;while(k<x)k++;return k;}", "bound", "true");
fail(
  "Unchecked symbolic array index",
  expression("xs:string[],i:number", "xs[i]"),
  "access",
  "true",
  "dense(xs)",
);
fail("Out-of-bounds array read", expression("xs:string[]", "xs[0]"), "access", "true", "dense(xs)");
fail(
  "Index guard justified only by its own read",
  expression("xs:number[]", "xs.length"),
  "access",
  "true",
  "dense(xs) @requires xs[0]===1",
);
fail(
  "Cast used as a runtime guarantee",
  expression("x:unknown", "x as number"),
  "ensures",
  "typeof result==='number'",
);
fail(
  "Rounding cancellation",
  expression("x:number", "(x+1)-x"),
  "ensures",
  "result===1",
  "x===9007199254740992",
);

fail(
  "Documented JSDoc default without a runtime fallback",
  "# /** @param {number} [x=3] */\nfunction f(x){return x;}",
  "ensures",
  "typeof result === 'number'",
  "",
  { file: "app.js" },
);
group = "Unsupported or effectful syntax";
refuse("Async function", "# async function f(){return 1;}", /synchronous/);
refuse("Generator", "# function* f(){yield 1;}", /synchronous/);
refuse("Async iteration", "# async function f(xs:any){for await(const x of xs){}return 1;}", /synchronous/);
refuse("Dynamic invocation", expression("cb:()=>number", "cb()"), /CallExpression/);
refuse("Recursive const helper", "# const f=(n:number):number=>n?f(n-1):0;", /Cyclic/);
refuse("Captured mutable state", "let n=1;\n# function f(){return n;}", /free variable/);
refuse("DOM access", expression("", "document.title"), /free variable/);
refuse("Network calls", expression("", "fetch('/')"), /CallExpression/);
refuse("Construction", expression("", "new Date()"), /NewExpression/);
refuse(
  "Receiver mutation",
  "class C{x:number=0; # f(){this.x++;return this.x;} }",
  /plain identifier/,
  {},
  "plainData(this)",
);
refuse(
  "Private slots",
  "class C{#value=1; # get x(){return this.#value;} }",
  /plain identifier/,
  {},
  "plainData(this)",
);
refuse("Decorated class", "@decorator class C { # f(){return 1;} }", /Decorated/);
refuse(
  "Nullish source of an empty object binding",
  "# function f(){const {}=null as any;return 1;}",
  /bindings require/,
);
refuse(
  "Non-iterable source of an empty array binding",
  "# function f(){const []={} as any;return 1;}",
  /bindings require/,
);
refuse("Resource disposal", "# function f(h:any){using d=h;return 1;}", /disposal/);
refuse("Exception handler", "# function f(){try{return 1;}finally{}}", /TryStatement/);
refuse("For-in enumeration", "# function f(x:object){for(const k in x){}return 1;}", /ForInStatement/);
refuse("Dynamic numeric interpolation", expression("n:number", "`value ${n}`"), /conversion/);
refuse("String conversion with possible object hooks", expression("x:object", "String(x)"), /conversion/);
refuse("Unspecified field read", expression("x:{n:number}", "x.n"), /property/);
refuse("Unspecified array access", expression("x:number[],i:number", "x[i]"), /dense/);
refuse("Sparse array literal", expression("", "[1,,2]"), /Sparse/);
refuse("Dynamic object keys", expression("key:string", "({[key]:1})"), /Dynamic record/);
refuse("Arbitrary loose equality", expression("x:any", "x==1"), /loose equality/);
refuse("Implicit mixed-type addition", expression("x:any", "x+1"), /numeric operands/);
refuse("Unsupported math intrinsic", expression("x:number", "Math.sin(x)"), /CallExpression/);
refuse("Regular expression call", expression("x:string", "/a/.test(x)"), /CallExpression/);
refuse("JSX element", expression("", "<main/>"), /JsxSelfClosingElement/, { file: "x.tsx" });
refuse("Side-effecting assignment in a return", expression("n:number", "n++"), /PostfixUnaryExpression/);
refuse(
  "Unknown import without a pinned source",
  "import {k} from './k.ts';\n# function f(){return k;}",
  /include/,
);

function run(p: Probe) {
  const d = (post: string) => {
    const tag = "/** " + (p.pre ? "@requires " + p.pre + " " : "") + "@ensures " + post + " */";
    const source = p.code.replace("# ", tag + " ");
    const includes = p.options.include
      ? new Map([[resolve("limits.ts"), "export const bound=32;"]])
      : new Map<string, string>();
    const defs = parse(p.options.file ?? "case.ts", source, includes, p.options);
    assert.equal(defs.length, 1);
    return defs[0];
  };
  if (p.reject) {
    assert.throws(() => d(p.post), p.reject);
    return "Rejected at translation";
  }
  const failure = (post: string, kind: string) => {
    assert.throws(
      () => check(d(post)),
      (e: unknown) => {
        if (!(e instanceof Refuted)) throw e;
        assert.equal(e.query.kind, kind);
        if (kind !== "domain") assert.ok(e.model);
        return true;
      },
    );
  };
  if (p.failure) {
    failure(p.post, p.failure);
    return "Fails " + p.failure + " check";
  }
  const r = check(d(p.post), 0, { requireRattle: p.options.native });
  assert.equal(r.claims, 1);
  assert.equal(!!r.anttDeclarations, !!p.options.native);
  failure("!(" + p.post + ")", "ensures");
  return p.options.native ? "Z3 and AnTT" : "Z3";
}
const names = new Set<string>();
let section = "",
  errors = 0;
const rows = [];
for (const p of probes) {
  assert.ok(!names.has(p.name));
  names.add(p.name);
  try {
    const result = run(p);
    if (p.group !== section) {
      section = p.group;
      rows.push("", "## " + section, "", "| Probe | Required outcome |", "| --- | --- |");
    }
    rows.push("| " + p.name + " | " + result + " |");
  } catch (e) {
    errors++;
    console.error(p.name, (e as Error).message.slice(0, 310));
  }
}
assert.equal(errors, 0, "A feature probe did not match its declared outcome");
const pass = probes.filter((p) => !p.failure && !p.reject).length,
  refused = probes.filter((p) => p.reject).length;
const failed = probes.length - pass - refused;
const output = [
  "# TypeScript proof support",
  "",
  "Run 'bun run features' to reproduce these " +
    probes.length +
    " probes. The [source and predicates](../bench/features.ts) specify the exact scope. A row covers its example within the [model assumptions](../AGENTS.md), not every use of a language feature.",
  "",
  "For each of " +
    pass +
    " accepted examples the checker proves the stated property on a nonempty domain and finds a counterexample to its logical negation. Another " +
    failed +
    " examples must fail a specific proof obligation and " +
    refused +
    " must be rejected for a specific translation error. A crash, timeout or missing model cannot count as a successful test.",
  "",
  "AnTT rows check the unsigned lowering here. The [native workflow](../.github/workflows/verdict.yml) separately builds the two production translation suites on Linux. JS and TSX probes cover selected bodies in those files. They do not verify application builds or rendering.",
  ...rows,
  "",
]
  .join("\n")
  .replace("'bun run features'", "`bun run features`");
const dest = join(import.meta.dirname, "../docs/support.md");
if (process.argv.includes("--record")) writeFileSync(dest, output);
assert.equal(readFileSync(dest, "utf8"), output, "Rebuild docs/support.md after reviewing the probes");
console.log({ pass, failed, refused, total: probes.length });
