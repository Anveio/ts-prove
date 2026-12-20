// Runtime regression check. Nothing extracted from a corpus repository is
// evaluated by the host. QuickJS runs inside WebAssembly without a module
// loader, host functions or app dependencies. One fresh context per body.
import assert from "node:assert/strict";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-wasmfile-release-sync";
import ts from "ts-parser";
import { tokens } from "./vectors.ts";

const Q = await newQuickJSWASMModuleFromVariant(variant);
// Preserve NaN, both signs of zero, UTF-16, BigInt, undefined, repeated
// references, property order and each input's opaque identity across the VM.
export function describeValue(v: any, refs: unknown[], seen: unknown[] = []): any {
  if (v === null) return ["null"];
  const t = typeof v;
  if (t === "number") {
    if (Number.isNaN(v)) return ["number", "NaN"];
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, v);
    return ["number", view.getUint32(0), view.getUint32(4)];
  }
  if (t === "boolean" || t === "string") return [t, v];
  if (t === "bigint") return ["bigint", String(v)];
  if (t === "undefined") return ["undefined"];
  const input = refs.indexOf(v);
  if (input >= 0) return ["input", input];
  if (t !== "object") throw Error("Unexpected output type " + t);
  const index = seen.indexOf(v);
  if (index >= 0) return ["alias", index];
  seen.push(v);
  return [
    Array.isArray(v) ? "array" : "object",
    Object.keys(v).map((k) => [k, describeValue(v[k], refs, seen)]),
  ];
}
function js(v: unknown, opaque: unknown[]) {
  if (v === undefined) return "void 0";
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "bigint") return v + "n";
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : String(v);
  const i = opaque.indexOf(v);
  assert.ok(i >= 0);
  return "refs[" + i + "]";
}
// Keep the parameter declarations, defaults and the executable body. A
// method/getter is detached from its receiver only for the no-this inventory.
// Syntax-only type parameters and the surrounding module are intentionally omitted.
export function extract(fn: ts.FunctionLikeDeclaration, deps: Map<string, string>) {
  const scope = Array.from(deps, ([name, text]) => "const " + name + "=(" + text + "\n);").join("\n");
  const params = fn.parameters.map((p) => p.getText()).join(",");
  const body = fn.body!;
  const source = ts.isBlock(body) ? body.getText() : "{return (" + body.getText() + "\n);}";
  return "const probe=(function(){\n" + scope + "\nreturn function(" + params + ")" + source + ";\n})();";
}
export function evaluate(code: string, rows: unknown[][], opaque = tokens) {
  const kinds = opaque.map((v) =>
    Array.isArray(v)
      ? "[]"
      : typeof v === "function"
        ? "(()=>{})"
        : typeof v === "symbol"
          ? "Symbol()"
          : "{}",
  );
  const ctx = Q.newContext();
  const start = performance.now();
  try {
    ctx.runtime.setMemoryLimit(32 * 1024 * 1024);
    ctx.runtime.setMaxStackSize(512 * 1024);
    ctx.runtime.setInterruptHandler(() => performance.now() - start > 1000);
    const input = rows.map((args) => "[" + args.map((v) => js(v, opaque)).join(",") + "]").join(",\n");
    const script = [
      '"use strict";',
      code,
      "const refs=[" + kinds.join(",") + "];",
      describeValue.toString(),
      "JSON.stringify([" +
        input +
        "].map(args=>{let value;try {value=probe(...args)}catch {return ['throw']}return describeValue(value,refs);}));",
    ].join("\n");
    const r = ctx.evalCode(script, "probe.js", { type: "global" });
    if (r.error) {
      try {
        throw Error("QuickJS rejected isolated probe " + ctx.getString(r.error).slice(0, 240));
      } finally {
        r.error.dispose();
      }
    }
    try {
      const result = JSON.parse(ctx.getString(r.value));
      assert.ok(Array.isArray(result) && result.length === rows.length);
      return result;
    } finally {
      r.value.dispose();
    }
  } finally {
    ctx.dispose();
  }
}
