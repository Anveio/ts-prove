import { allocations, slot } from "./aggregate.ts";
import { kinds, requireThat, type Definition, type Sort } from "./ir.ts";
import { is, project } from "./smt-values.ts";
import type { Query } from "./smt.ts";

function fromBits(input: string) {
  requireThat(/^#x[0-9a-f]{16}$/i.test(input), "Missing Float64");
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, BigInt("0x" + input.slice(2)));
  const v = view.getFloat64(0);
  return Object.is(v, -0) ? "-0" : String(v);
}
// Request typed projections only. Never parse a solver term as executable code.
export function modelRequest(d: Definition, q: Query, stringLimit = 32) {
  requireThat(
    Number.isInteger(stringLimit) && stringLimit >= 1 && stringLimit <= 8192,
    "Invalid model string bound",
  );
  const data: string[] = [],
    names: string[] = [];
  const add = (sort: string, term: string) => {
    const name = "out" + names.length;
    names.push(name);
    data.push("(define-fun " + name + " () " + sort + " " + term + ")");
    return (values: Map<string, string>) => {
      const v = values.get(name);
      requireThat(v !== undefined, "Missing model field " + name);
      return v;
    };
  };
  type Reader = (v: Map<string, string>) => string;
  function read(sort: Sort, x: string, output = false): Reader {
    if (sort === "number") {
      const bits = add("(_ BitVec 64)", `(ite (fp.isNaN ${x}) #x7ff8000000000000 (fp.to_ieee_bv ${x}))`);
      return (v) => fromBits(bits(v));
    }
    if (sort === "boolean") return add("Bool", x);
    if (sort === "bigint") {
      const n = add("Int", x);
      return (v) => n(v) + "n";
    }
    if (sort === "string") {
      if (q.stringUnit !== undefined) {
        const unit = q.stringUnit;
        const length = add("Int", x);
        return (v) => {
          const n = Number(length(v));
          if (n < 0 && q.words) {
            const word = q.words[-1 - n];
            requireThat(word !== undefined, "Unknown literal string tag");
            return JSON.stringify(word);
          }
          requireThat(Number.isSafeInteger(n) && n >= 0, "Invalid string length");
          // Length-only reasoning determines the length of a derived
          // result, but the input filler need not match its contents.
          if (output && n > 0) return "<utf16 length " + n + ">";
          return n <= stringLimit
            ? JSON.stringify(String.fromCharCode(unit).repeat(n))
            : "<utf16 " + unit + " x " + n + ">";
        };
      }
      const len = add("Int", "(seq.len " + x + ")");
      const chars = Array.from({ length: stringLimit }, (_, i) =>
        add("(_ BitVec 16)", `(ite (< ${i} (seq.len ${x})) (seq.nth ${x} ${i}) #x0000)`),
      );
      return (v) => {
        const n = Number(len(v));
        const s = String.fromCharCode(...chars.slice(0, n).map((c) => parseInt(c(v).slice(2), 16)));
        return JSON.stringify(s) + (n > stringLimit ? "… (" + n + " UTF-16 units)" : "");
      };
    }
    if (sort === "null" || sort === "undefined") return () => sort;
    const tag = add(
      "Int",
      kinds.reduceRight((z, k, i) => `(ite ${is(k, x)} ${i} ${z})`, "-1"),
    );
    const readers = kinds.map((k): Reader => {
      if (k === "object" || k === "array" || k === "function" || k === "symbol") {
        const n = add("Int", project(k, x));
        return (v) => "<" + k + " " + n(v) + ">";
      }
      return read(k, project(k, x), output);
    });
    return (v) => readers[Number(tag(v))](v);
  }
  const items: [string, Reader][] = [...d.params, ...(d.fields ?? [])].map((p, i) => [
    p.name,
    read(p.sort, "x" + i),
  ]);
  if (q.kind === "ensures") items.push(["result", read(d.body.sort, "result", true)]);
  const positions = (d.projections ?? []).map((p) => ({
    name: items[p.field][0],
    get: read("number", "readIndex" + p.field),
  }));
  const slots = new Map<string, { key: string; get: Reader }[]>();
  if (q.kind === "ensures")
    for (const [id, v] of allocations(d.body)) {
      const tag = "<" + (v.op === "newArray" ? "array" : "object") + " -" + id + ">";
      slots.set(
        tag,
        v.args.map((child, i) => ({
          key: v.op === "newArray" ? "[" + i + "]" : "." + v.keys![i],
          get: read(child.sort, slot(v, i), true),
        })),
      );
    }
  const smt = [
    q.smt.slice(0, q.smt.lastIndexOf("(check-sat")),
    ...data,
    q.smt.slice(q.smt.lastIndexOf("(check-sat")).trimEnd(),
    ...(names.length ? ["(get-value (" + names.join(" ") + "))"] : []),
    "",
  ].join("\n");
  function decode(output: string) {
    requireThat(/^sat\b/.test(output), "No model returned");
    const values = new Map<string, string>();
    for (const m of output.matchAll(/\((out\d+)\s+(true|false|#x[\da-f]+|\d+|\(-\s+\d+\))\)/gi)) {
      values.set(m[1], m[2].replace(/^\(-\s+(\d+)\)$/, "-$1"));
    }
    const model = Object.fromEntries(items.map(([k, get]) => [k, get(values)])) as Record<string, string>;
    for (const p of positions) {
      const i = Number(p.get(values));
      const base = p.name.split("[")[0];
      if (Number.isInteger(i) && i >= 0 && i < Number(model[base + ".length"])) {
        const key = base + "[" + i + "]";
        requireThat(
          !Object.hasOwn(model, key) || model[key] === model[p.name],
          "Inconsistent input projections",
        );
        model[key] = model[p.name];
      }
      delete model[p.name];
    }
    for (const key of Object.keys(model)) {
      const item = key.match(/^([^[]+)\[(\d+)\]$/);
      if (item && Number(model[item[1] + ".length"]) <= Number(item[2])) delete model[key];
    }
    const seen = new Set<string>();
    function expand(prefix: string) {
      const id = model[prefix];
      if (seen.has(id)) return;
      seen.add(id);
      for (const f of slots.get(id) ?? []) {
        const name = prefix + f.key;
        model[name] = f.get(values);
        expand(name);
      }
    }
    if (q.kind === "ensures") expand("result");
    return model;
  }
  return { smt, decode };
}
