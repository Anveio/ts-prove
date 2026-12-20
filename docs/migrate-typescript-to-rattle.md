# Incremental migration from TypeScript to Rattle

Suppose a TypeScript service already computes the number of frames in a half-open interval. An agent is about to change the arithmetic. The behavior you want to preserve is that the number of frames is positive and that advancing from the start by that many frames reaches the end.

For a first pass on a larger project, run `bun run scan ../app/src/range.ts` to find supported bodies and `bun run guards ../app/src/range.ts` to check [existing type predicates](signatures.md) without edits. The [production survey](production-coverage.md) shows where translation currently stops. Start with pure, synchronous functions whose callers can establish all input assumptions. See the [Three.js endpoint example](../bench/integration/README.md) for a change that passes ordinary tests and fails an IEEE 754 contract.

## 1. State the caller's promise

Keep the application toolchain in place. In a separate directory, [install ts-prove](../README.md#try-it-on-bun). Add this comment above the existing function.

```ts
/**
 * @requires u32(first) && u32(end) && first < end
 * @ensures result > 0
 * @ensures first + result === end
 */
export function frameCount(first: number, end: number): number {
  return end - first;
}
```

`u32` means an integer between 0 and 4,294,967,295. The numeric model admits negative zero. A nonnegative safe integer up to 9,007,199,254,740,991 can use `index53`. These are contract predicates. There is no runtime cast or caller check. Confirm that callers really satisfy the assumptions.

## 2. Check the unchanged implementation

From the tool checkout, use a path to your application's annotated file. The commands below use the included [example](../examples/legacy.ts).

```sh
bun run check examples/legacy.ts --require-rattle --expect 1 --expect-claims 2 --out .proofs
```

Run the app's normal compiler and tests separately. In CI, use a fresh artifact directory and keep the expected counts under review. Counts catch deletions. They cannot detect a weakened clause with the same count.

The verifier parses the body and comments into typed expressions, then asks whether **any** input meeting the requirements violates a postcondition. A satisfiable domain and unsatisfiable violation queries are required. An unknown result, timeout, malformed predicate, reachable throw or unsupported operation fails the check.

```sh
bun run check examples/rounding.ts --json
```

This intentional failure has `first = 0.2`, `end = 0.9` and `result = 0.7`. The sum rounds to `0.8999999999999999`. A proof over mathematical reals alone would miss it. Use a floating-point contract appropriate for the application when fractional values are valid.

## 3. Review the translation

The manifest records input hashes, types, claims, checker verdicts and the native symbol for each translated function. Review the generated files.

- `f0-0.smt2` checks for an input satisfying the preconditions. Each later query seeks a violating input. Floating-point operations use binary64, round-to-nearest ties-to-even for ordinary arithmetic and JS-specific signed zero handling.
- `src/Lib.antt` checks a concrete witness and symbolic paths with AnTT's natural-number solver. For subtraction it requires the subtrahend to be no larger than the minuend. It checks the ranges of arithmetic terms so that truncating natural subtraction, bounded unsigned arithmetic and JavaScript's exact integer arithmetic agree on the stated domain.
- `main.rt` contains a translation and a client that calls it. A generated file has no proof status by itself.

For a proof-enabled native build, follow the [Linux runner setup](../.github/workflows/verdict.yml). With the pinned compiler workspace exported in `RATTLE_ROOT`, run `bun run check examples/legacy.ts --native`. A successful native run checks the linked program with an empty axiom list. The repository's CI also tests a broken return.

## 4. Expand only where the guarantee applies

The numeric fragment supports ordinary function declarations, function-valued variables, internal modules and static methods. A JS function may use numeric JSDoc parameter types. Put the contract block above the original JSDoc so the TypeScript compiler still sees its parameter declarations. Named numeric constants need an explicit source via `--include`. See the [agent guide](../AGENTS.md) for limits.

For the oldest compilers, invoke `bun run check examples/ts08/invert.ts --legacy-bool`. Use this switch only for historical built-in `bool`. An alias in a modern codebase can mean something else.

The [examples from production repositories](../bench/README.md) show how the same process works on older and current code. The trusted boundary includes this parser and translator, immutable standard built-ins, primitives meeting declared types, successful module initialization and faithful compilation by the app's toolchain. A proof of a function's return value does not establish correctness of surrounding state, I/O or call sites.
