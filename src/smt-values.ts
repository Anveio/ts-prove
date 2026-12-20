import type { Expr, Kind, Sort } from "./ir.ts";
import { kinds, requireThat } from "./ir.ts";

const names: Record<Kind, string> = {
  number: "Num",
  boolean: "Bool",
  string: "Str",
  bigint: "Big",
  object: "Obj",
  array: "Arr",
  function: "Fn",
  symbol: "Sym",
  null: "Null",
  undefined: "Undef",
};
export const storage = (s: Sort) =>
  s === "number"
    ? "Float64"
    : s === "boolean"
      ? "Bool"
      : s === "string"
        ? "Units"
        : s === "bigint"
          ? "Int"
          : "JS";
export const is = (k: Kind, x: string) => "((_ is V" + names[k] + ") " + x + ")";
export const project = (k: Kind, x: string) =>
  k === "null" || k === "undefined" ? x : "(get" + names[k] + " " + x + ")";
export const membership = (ks: Kind[], x: string) =>
  ks.length ? "(or " + ks.map((k) => is(k, x)).join(" ") + ")" : "false";
export const extendedDefinitions = [
  "(define-sort Units () (Seq (_ BitVec 16)))",
  "(declare-datatypes () ((JS (VNum (getNum Float64)) (VBool (getBool Bool)) (VStr (getStr Units)) (VBig (getBig Int)) VNull VUndef (VObj (getObj Int)) (VArr (getArr Int)) (VFn (getFn Int)) (VSym (getSym Int)))))",
  "(define-fun validLength ((s Units)) Bool (<= (seq.len s) 9007199254740991))",
];
export const lengthDefinitions = [
  "(define-sort Units () Int)",
  extendedDefinitions[1],
  "(define-fun validLength ((s Units)) Bool (and (<= 0 s) (<= s 9007199254740991)))",
];
export const units = (s: string, byLength = false) => {
  if (byLength) return String(s.length);
  requireThat(s.length <= 8192, "String literal is too long for a proof");
  const cells = Array.from(
    { length: s.length },
    (_, i) => "(seq.unit #x" + s.charCodeAt(i).toString(16).padStart(4, "0") + ")",
  );
  if (!cells.length) return "(as seq.empty Units)";
  return cells.length === 1 ? cells[0] : "(seq.++ " + cells.join(" ") + ")";
};
function presence(sort: Kind | "unknown", x: string, byLength: boolean): string {
  switch (sort) {
    case "number":
      return `(not (or (fp.isNaN ${x}) (fp.isZero ${x})))`;
    case "string":
      return byLength ? `(> ${x} 0)` : `(> (seq.len ${x}) 0)`;
    case "bigint":
      return `(distinct ${x} 0)`;
    case "boolean":
      return x;
    case "null":
    case "undefined":
      return "false";
    case "unknown":
      return (
        "(or " + kinds.map((k) => `(and ${is(k, x)} ${presence(k, project(k, x), byLength)})`).join(" ") + ")"
      );
    default:
      return "true";
  }
}
function typeString(s: Kind | "unknown", x: string, byLength: boolean): string {
  if (s !== "unknown") return units(s === "null" || s === "array" ? "object" : s, byLength);
  return kinds.reduceRight(
    (other, k) => `(ite ${is(k, x)} ${typeString(k, x, byLength)} ${other})`,
    units("undefined", byLength),
  );
}
export const integerLiteral = (n: string) => (n.startsWith("-") ? "(- " + n.slice(1) + ")" : n);
export function quotient(a: string, b: string) {
  const q = `(div (abs ${a}) (abs ${b}))`;
  return `(ite (= (< ${a} 0) (< ${b} 0)) ${q} (- ${q}))`;
}
export function equalTerm(sort: Sort, a: string, b: string, same: boolean) {
  if (same) return `(= ${a} ${b})`;
  if (sort === "number") return `(fp.eq ${a} ${b})`;
  if (sort === "unknown")
    return `(ite (and ${is("number", a)} ${is("number", b)}) (fp.eq (getNum ${a}) (getNum ${b})) (= ${a} ${b}))`;
  return `(= ${a} ${b})`;
}
export function valueTerm(e: Expr, a: string, b: string, byLength = false): string {
  switch (e.op) {
    case "string":
      return units(e.text!, byLength);
    case "bigint":
      return integerLiteral(e.text!);
    case "undefined":
      return "VUndef";
    case "null":
      return "VNull";
    case "tag":
      return membership(e.kinds!, a);
    case "box": {
      const sort = e.args[0].sort;
      requireThat(sort !== "unknown", "Already boxed");
      return sort === "null" || sort === "undefined" ? a : "(V" + names[sort] + " " + a + ")";
    }
    case "unbox":
      requireThat(e.sort !== "unknown", "Unbox needs a target");
      return project(e.sort, a);
    case "typeOf":
      return typeString(e.args[0].sort, a, byLength);
    case "truthy":
      return presence(e.args[0].sort, a, byLength);
    case "length":
      return `((_ to_fp_unsigned 11 53) RNE ((_ int_to_bv 53) ${byLength ? a : "(seq.len " + a + ")"}))`;
    case "concat":
      return byLength ? `(+ ${a} ${b})` : `(seq.++ ${a} ${b})`;
    case "validLength":
      return `(validLength ${a})`;
    case "startsWith":
      return byLength ? `(<= ${b} ${a})` : `(seq.prefixof ${b} ${a})`;
    case "endsWith":
      return byLength ? `(<= ${b} ${a})` : `(seq.suffixof ${b} ${a})`;
    case "includes":
      return byLength ? `(<= ${b} ${a})` : `(seq.contains ${a} ${b})`;
    case "charAt":
      return `(seq.at ${a} ${e.value})`;
    case "slice":
      return `(seq.extract ${a} ${e.value} ${e.text ?? "(seq.len " + a + ")"})`;
    default:
      throw Error("No model for " + e.op);
  }
}
export function bigTerm(e: Expr, a: string, b: string): string {
  switch (e.op) {
    case "neg":
      return `(- ${a})`;
    case "/":
      return quotient(a, b);
    case "%":
      return `(- ${a} (* ${b} ${quotient(a, b)}))`;
    case "+":
    case "-":
    case "*":
    case "<":
    case "<=":
    case ">":
    case ">=":
      return `(${e.op} ${a} ${b})`;
    default:
      throw Error("Unsupported BigInt operation " + e.op);
  }
}
