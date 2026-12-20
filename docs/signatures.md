# Verify TypeScript type guards and return annotations

The quickest way to test an existing implementation is to check a promise the function already makes.

```sh
bun run setup:z3
bun run guard:demo
bun run guards ../app/src --json
bun run signatures ../app/src/domain.ts --expect 3
```

Run these commands in a [ts-prove checkout](../README.md#try-it-on-bun). The first two are self-contained. The demo downloads three pinned files, checks their hashes and verifies that both TypeScript compilers accept the isolated functions and callers in strict mode. It succeeds only if all three counterexamples reproduce. The last two commands inspect your files without changing or executing them. These checks use Z3. Keep your usual type checks.

## A guard describes both branches

Consider a function that tests whether something is a nonnegative number.

```ts
function accepts(x: unknown): x is number {
  return typeof x === "number" && x >= 0;
}
```

True implies number. False can also mean `-1` or `NaN`. [TypeScript uses both directions](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-5.html#inferred-type-predicates). A caller can narrow a union too far.

```ts
function describe(x: number | string) {
  if (accepts(x)) return "accepted";
  return x.toUpperCase();
}
describe(-1); // Both strict compilers accept this. It throws TypeError.
```

Use a `boolean` return for a validation check. Narrow using `typeof` separately. If the intent is to accept every number, test `typeof x === "number"` alone. The right fix depends on the intended API.

The verifier checks that there is an input, that the function stays within any loop bound, that all modeled paths return normally, and that the result is boolean. It then checks both implications separately. The solver asks if either implication has a counterexample. A verified predicate needs both answers to be unsatisfiable. For ordinary return annotations it checks the declared result type under the same normal-return requirement.

## What the demo reproduces

| Unedited declaration | Input | Observed result |
| --- | --- | --- |
| [Ky `isNonNegativeNumber`](https://github.com/sindresorhus/ky/blob/1feef4d0774c3704a5bf1e36f3c9f4e10367b72a/source/utils/is.ts#L8) | `-1` | Returns `false`. The synthetic caller above attempts a string operation on a number. |
| [VS Code `optionalString`](https://github.com/microsoft/vscode/blob/281d13b6dbb0010824c5a15b782d9f71639e9008/src/vs/platform/agentHost/node/agentHostSessionStateDatabase.ts#L494) | `{}` | Returns the same object despite `string \| undefined`. |
| [VS Code `valueValidatesAsType`](https://github.com/microsoft/vscode/blob/281d13b6dbb0010824c5a15b782d9f71639e9008/src/vs/workbench/services/preferences/common/preferencesValidation.ts#L96) | `undefined, "object"` or `0, "object"` | Returns `undefined` or `0` despite `boolean`. |

The [demo](../bench/corpus/guard-demo.ts) supplies its own callers. In the application a database schema can constrain inputs, a caller may only need truthiness, and a validator can deliberately reject some numbers. These are counterexamples to the declarations in isolation. Check actual call sites before reporting an upstream bug.

## Reading an audit

- `guards` selects explicit type predicates on implementations. `signatures` adds explicit return types. Inferred types, signatures without bodies and JSDoc-only return types are outside the count. The implementation signature is the subject even for overloaded functions.
- Supported targets include primitive types, `object` (including functions and arrays), literal types and unions. Type assertions are erased. Unsupported assertions, imported target types, complex structural types and opaque effects are reported. Use `scan` for a separate translation inventory.
- The model assumes callers honor the declared parameters, including strict nullability. It uses ordinary ECMAScript values with standard built-ins in initialized modules. A missing or opaque input annotation may be widened to all values. Proofs on that larger domain are valid under the narrower input contract. A possible violation relying on a widened domain is marked unsupported. No `@requires` comment is assumed by these commands.
- `verified` means all obligations passed under the model. `refuted` can mean a false implication or wrong return value, a possible abrupt completion, or a feasible extra iteration. Read the failing check label. A reachable throw can be intentional. A bound failure calls for a stronger argument or a larger checked bound. No termination verdict is inferred beyond it.
- `empty`, `unsupported` and `inconclusive` get no proof credit. A missing solver, unknown answer or timeout cannot verify a function. The commands exit unsuccessfully on any gap, parse failure, zero selected declarations or an unexpected `--expect` count. `--json` preserves locations, checks, reasons, model values and whether the input domain was widened.
- Strings use UTF-16. If nothing observes contents, an integer length in the ECMAScript range suffices. A repeated code unit may witness a violation for content-sensitive checks. A successful proof can never rely on such a restricted sample. A model like `<utf16 120 x 8001>` means 8,001 repetitions of code unit 120. `<utf16 length 8001>` describes an output by length alone. A displayed prefix followed by an ellipsis omits later units. Bounds close to `2^53−1` exceed real engine allocation limits. The audit lists them separately.

## Pinned production results

[The audit](../bench/corpus/signatures.json) covers 241,944 implementations from 33 snapshots. 130,166 lack an explicit return annotation.

| Implementation annotation | Total | Body unsupported | Additional unsupported | Verified | Failing obligation |
| --- | ---: | ---: | ---: | ---: | ---: |
| Explicit type predicate | 2,959 | 2,480 | 290 | 146 | 43 |
| Ordinary return | 108,819 | 106,068 | 1,273 | 1,283 | 195 |

All 43 predicate failures were false-branch counterexamples. The 195 ordinary failures split into two wrong result types, 35 reachable throws, 26 loop-bound failures and 132 theoretical string-length overflows. The 43 predicate failures, two wrong results and 35 throws replayed on both compiler outputs. The remaining 158 cases have no engine replay. Empty and inconclusive counts were zero.

Use `bun run corpus:fetch` and `bun run corpus:scan` before `bun run corpus:signatures`. The runner records per-body rows in `.cache/analysis/signatures-all.json` and keeps the exact SMT queries by digest. The [corpus protocol](../bench/corpus/README.md) explains project selection and the other experiments. Counts from different experiments overlap.
