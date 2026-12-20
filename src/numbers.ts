// ECMAScript Number operations with no coercion of other types.
import type { Op } from "./ir.ts";

export const bits = (x: number) => {
  // ECMAScript Number has one NaN value. Host-generated signs and
  // payloads must never affect the query bytes or a cross-CPU snapshot.
  if (Number.isNaN(x)) return "((_ to_fp 11 53) #x7ff8000000000000)";
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  return "((_ to_fp 11 53) #x" + view.getBigUint64(0).toString(16).padStart(16, "0") + ")";
};
const half = bits(0.5),
  one = bits(1);
export const unaryMath = new Set(["floor", "abs", "trunc", "ceil", "round", "sign", "fround", "clz32"]);
export const numberOps = new Set(["+", "-", "*", "/", "%", "&", "|", "^", "<<", ">>", ">>>"]);
export const numericConstants: Record<string, number> = {
  "Math.PI": Math.PI,
  "Math.E": Math.E,
  "Math.SQRT2": Math.SQRT2,
  "Math.SQRT1_2": Math.SQRT1_2,
  "Math.LN2": Math.LN2,
  "Math.LN10": Math.LN10,
  "Math.LOG2E": Math.LOG2E,
  "Math.LOG10E": Math.LOG10E,
  "Number.MAX_VALUE": Number.MAX_VALUE,
  "Number.MIN_VALUE": Number.MIN_VALUE,
  "Number.MAX_SAFE_INTEGER": Number.MAX_SAFE_INTEGER,
  "Number.MIN_SAFE_INTEGER": Number.MIN_SAFE_INTEGER,
  "Number.EPSILON": Number.EPSILON,
  "Number.NaN": NaN,
  "Number.POSITIVE_INFINITY": Infinity,
  "Number.NEGATIVE_INFINITY": -Infinity,
};
// The unbiased exponent E determines which bits of the 53-bit significand
// survive truncation modulo 2^32. E < 0 and E >= 84 contribute zero, including
// zero, subnormals, infinities and NaNs. Negation is modulo 2^32.
export const wordDefinition = `(define-fun word ((x Float64)) (_ BitVec 32)
 (let ((u (fp.to_ieee_bv x)))
  (let ((e ((_ zero_extend 53) ((_ extract 62 52) u)))
        (s ((_ zero_extend 11) (concat #b1 ((_ extract 51 0) u)))))
   (let ((m ((_ extract 31 0)
       (ite (bvult e (_ bv1075 64))
         (bvlshr s (bvsub (_ bv1075 64) e))
         (bvshl s (bvsub e (_ bv1075 64)))))))
    (ite (or (fp.isNaN x) (bvult e (_ bv1023 64)) (bvuge e (_ bv1107 64)))
      #x00000000 (ite (fp.isNegative x) (bvneg m) m))))))`;
const signed = (bv: string) => "((_ to_fp 11 53) RNE " + bv + ")";
const unsigned = (bv: string) => "((_ to_fp_unsigned 11 53) RNE " + bv + ")";
export function numberTerm(op: Op, a: string, b: string, word: () => void): string {
  switch (op) {
    case "%": {
      // IEEE remainder uses a nearest quotient. Restore the JS truncating
      // quotient if a nonzero remainder has the wrong sign. Preserve -0.
      return `(let ((r (fp.rem ${a} ${b})))
        (ite (or (fp.isNaN r) (fp.isZero r) (= (fp.isNegative r) (fp.isNegative ${a}))) r
          (fp.add RNE r (ite (fp.isNegative ${a}) (fp.neg (fp.abs ${b})) (fp.abs ${b})))))`;
    }
    case "round":
      return `(let ((r (fp.roundToIntegral RNE ${a})))
        (ite (fp.eq (fp.sub RNE ${a} r) ${half}) (fp.roundToIntegral RTP ${a}) r))`;
    case "sign":
      return `(ite (or (fp.isNaN ${a}) (fp.isZero ${a})) ${a} (ite (fp.isNegative ${a}) ${bits(-1)} ${one}))`;
    case "fround":
      return `((_ to_fp 11 53) RNE ((_ to_fp 8 24) RNE ${a}))`;
    case "clz32": {
      word();
      let out = bits(32);
      for (let i = 0; i < 32; i++) out = `(ite (= ((_ extract ${i} ${i}) input) #b1) ${bits(31 - i)} ${out})`;
      return `(let ((input (word ${a}))) ${out})`;
    }
    case "~":
      word();
      return signed(`(bvnot (word ${a}))`);
    case "&":
    case "|":
    case "^":
    case "imul": {
      word();
      const fn = { "&": "bvand", "|": "bvor", "^": "bvxor", imul: "bvmul" }[op];
      return signed(`(${fn} (word ${a}) (word ${b}))`);
    }
    case "<<":
    case ">>":
    case ">>>": {
      word();
      const fn = { "<<": "bvshl", ">>": "bvashr", ">>>": "bvlshr" }[op];
      return (op === ">>>" ? unsigned : signed)(`(${fn} (word ${a}) (bvand (word ${b}) #x0000001f))`);
    }
    default:
      throw Error("No numeric model for " + op);
  }
}
