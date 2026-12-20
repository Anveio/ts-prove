import { expect, test } from "bun:test";
import { describeValue, evaluate } from "../bench/corpus/engine.ts";
import { tokens } from "../bench/corpus/vectors.ts";

test("the isolated JS runner preserves special values, input identity, aliasing and throws", () => {
  const v = [
    0,
    -0,
    NaN,
    Infinity,
    -Infinity,
    5e-324,
    42n,
    undefined,
    null,
    false,
    "x\u0000\ud800",
    ...tokens,
  ];
  const result = evaluate(
    "const probe=(x)=>{const k={x};return [k,k,{x}];}",
    v.map((x) => [x]),
  );
  const expected = v.map((x) => {
    const k = { x };
    return describeValue([k, k, { x }], tokens);
  });
  expect(result).toEqual(expected);
  expect(result[0]).not.toEqual(result[1]);
  expect(evaluate("const probe=()=>{throw Error()}", [[]])).toEqual([["throw"]]);
  expect(evaluate("const probe=()=>[typeof process,typeof Bun,typeof require,typeof fetch]", [[]])).toEqual([
    describeValue(Array(4).fill("undefined"), tokens),
  ]);
});
