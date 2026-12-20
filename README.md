# ts-prove

[![Contract checks](https://github.com/Anveio/ts-prove/actions/workflows/checks.yml/badge.svg)](https://github.com/Anveio/ts-prove/actions/workflows/checks.yml) [![Inventory](https://github.com/Anveio/ts-prove/actions/workflows/corpus.yml/badge.svg)](https://github.com/Anveio/ts-prove/actions/workflows/corpus.yml) [![Native Rattle](https://github.com/Anveio/ts-prove/actions/workflows/verdict.yml/badge.svg)](https://github.com/Anveio/ts-prove/actions/workflows/verdict.yml)

Add a guarantee to an existing TypeScript function. Keep the implementation, the app's compiler and its build. Run this separate Bun tool in CI to check the guarantee or get a counterexample.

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

The first line limits callers to ordered, unsigned 32-bit integers. The next two lines must hold for **every** such pair. Change the return to `end - first - 1` and the first guarantee fails. Drop the integer assumption and the second guarantee can fail even with finite, ordered inputs. Try `0.2` and `0.9`.

## Try it on Bun

Install modern Bun and Python with pip. The verifier lives in its own checkout.

```sh
git clone https://github.com/Anveio/ts-prove
cd ts-prove
bun install --frozen-lockfile --ignore-scripts
bun run setup:z3
bun run lerp                    # try the Three.js regression
bun run check examples/finite.ts
bun run check examples/rounding.ts --json  # intentional failure
```

For unsigned contracts, install Git, rustup and a native Rust build toolchain. Building the pinned AnTT checker takes several minutes the first time.

```sh
bun run setup:antt
bun run check examples/legacy.ts --require-rattle --expect 1 --expect-claims 2 --out .proofs
bun run demo
bun run self  # checks the verifier’s own arithmetic helper
```

Point the checker at a file in another checkout with `bun run check ../app/src/range.ts`. No package, runtime wrapper, tsconfig change or compiler plugin goes in the app. Use `Z3` and `ANTT` for absolute paths to existing checker binaries.

## A regression that passed the Three.js tests

All 2,163 passing Three.js core tests stayed green after we replaced the body of [`lerp`](https://github.com/mrdoob/three.js/blob/3927a1ffcee160651548290b611850d55962bc1b/src/math/MathUtils.js#L117) in a local copy. Both forms interpolate the same way over the real numbers.

```js
// Original
return (1 - t) * x + t * y

// Experimental edit
return x + (y - x) * t
```

With `x = 1e308`, `y = -1e308` and `t = 0`, the subtraction overflows. Multiplying the resulting infinity by zero produces `NaN`. The original returns `x`. The endpoint condition `@ensures t !== 0 || result === x` rejected the edit.

`bun run lerp` checks the original and the edit with Z3 and replays both compiler outputs. `bun run edits` covers [seven experiments](bench/integration/README.md) including a regression our original specification missed. Across the original and comment-only copies, 9,008 upstream tests passed per copy with identical test identities and outcomes. Only selected suites ran.

## Try an existing type guard

A function declared `x is number` must also exclude numbers when it returns false. Ky's [nonnegative-number guard](https://github.com/sindresorhus/ky/blob/1feef4d0774c3704a5bf1e36f3c9f4e10367b72a/source/utils/is.ts#L8) rejects `-1`. A strict caller can then mistake that number for a string.

```sh
bun run guard:demo                    # reproduce Ky and two VS Code examples
bun run guards ../app/src --json      # check explicit predicates without adding comments
bun run signatures ../app/src/util.ts # include explicit return types
```

[How signature checks work](docs/signatures.md) explains what failed in each example and why a counterexample in isolation needs a call-site review. These commands use Z3. Keep the standard TypeScript build.

## What can I verify?

Start with a pure function whose behavior you can specify independently. The [executable language matrix](docs/support.md) includes success cases, demonstrably false claims and rejected syntax. Run `bun run features` to check it. Async and generator bodies, network access, uncontrolled callbacks, arbitrary heap mutation and many other operations remain outside the current model.

## Which proof ran?

- **Z3** checks that the preconditions are satisfiable, that no allowed path throws and that each postcondition has no counterexample in the supported JavaScript model. It covers [binary64](https://smt-lib.org/theories-FloatingPoint.shtml) including signed zero and NaN, 32-bit bitwise operations, BigInt arithmetic, UTF-16 strings and tagged values. Each bounded loop needs its own completion check.
- **AnTT** also checks a witness, each branch, subtraction safety and intermediate bounds for the exact unsigned fragment. This is the proof checker from [Rattle](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt).
- **Native Rattle** verifies a generated, linked program on Linux x86-64. [The workflow](.github/workflows/verdict.yml) builds [the translated bodies](bench/generated.rt) with proofs enabled and an empty axiom list. It also checks that a broken return is rejected. Use `--native` with a bootstrapped `RATTLE_ROOT`. The `--require-rattle` flag requires translation and AnTT checks. Only `--native` runs the linked native build locally.
- **Emit** writes proof inputs for inspection. It runs no checker. The manifest labels the actual checks.

The parser and translation are trusted. The [witness helper](src/witness.ts) is checked against its own four postconditions. The rest of the verifier is outside that proof. Rattle checks its generated program. General floating-point and unknown-value contracts use Z3. A proof applies to the named body under its assumptions. It does not certify call sites, the whole repository, the TypeScript compiler or an arbitrary JavaScript runtime.

## Check coverage before adding contracts

Run `bun run scan ../app/src --details --json` to inventory TypeScript and JavaScript functions, methods and callbacks. A candidate is a body the frontend can translate without additional source dependencies. This command does not invent contracts or run a solver. Unhandled statements, including resource disposal via `using`, are rejected.

[See per-project results, feature coverage and blockers](docs/production-coverage.md). Run `bun run explore` to generate an offline, searchable HTML report from the recorded evidence. The [production benchmark](bench/corpus/README.md) covers 32 repositories at pinned revisions. Both inventories use the same 15,341 files and 241,944 callable bodies. The translator handled **7,784 bodies (3.22%)** without added data assumptions, up from 147 at the original revision. Each candidate underwent in-file annotation tests and [concrete comparison](bench/corpus/differential.json) with the solver. Across 206,730 input vectors, 206,519 finished within the iteration budget. Both TypeScript compiler outputs [matched in QuickJS](bench/corpus/runtime.json) on those inputs. Most production code remains outside the model. The separate proof suite checks **216 postconditions on 72 selected bodies across all 32 repositories** and replays a deliberately false claim for each. Read the [individual results](bench/corpus/proofs.json) before generalizing.

```sh
bun run corpus:prove ky pixi/right remotion/transformOriginKeywordOptions
bun run corpus:verify
```

Ky’s [production lint and distribution check](bench/integration/README.md#ky-lint-and-distribution) also caught a placement issue. Put proof comments above next-line directives and existing JSDoc. Builds that retain comments can change emitted declarations and source maps.

The [signature audit](docs/signatures.md#pinned-production-results) found 43 false-branch counterexamples and two wrong return types that replayed on both compiler outputs. [Strict multi-file builds](bench/corpus/builds.json) compare declarations and JavaScript across 13 projects. Six of 26 compiler and project combinations had pre-existing diagnostics. Adding comments left the diagnostics and every emitted file unchanged.

[The numeric stress test](bench/corpus/finite.json) proved that 287 of 401 candidates return finite numbers on finite numeric inputs. Both compiler outputs reproduced 82 nonfinite results and 16 throws. Another 16 exceeded the loop bound. In Three.js, [smoothstep](https://github.com/mrdoob/three.js/blob/3927a1ffcee160651548290b611850d55962bc1b/src/math/MathUtils.js#L168) can return `NaN` for `(1e308, -Number.MAX_VALUE, Number.MAX_VALUE)`. Both differences overflow. The stress test is deliberately stronger than many APIs promise.

### Data assumptions

```ts
/**
 * @requires dense(xs)
 * @requires xs.length > 0
 * @ensures Object.is(result, xs[0])
 */
function head<T>(xs: readonly T[]) { return xs[0] }
```

Use `dense(xs)` for a present, hole-free array with standard iteration. The checker proves the index is in bounds, including reads in the specification. For a variable index, a typical precondition is `u32(i) && i < xs.length`. Use `plainData(p)` for a present, non-array, non-callable object with ordinary, stable data properties that satisfy the declared field types. For methods and getters use `plainData(this)` and for destructured parameters use `plainData($arg0)` or `dense($arg0)`. No getters on the data fields, proxies or mutation during the call. These are explicit caller obligations. Readonly types alone cannot establish them.

## Older TypeScript

[170 compiler versions](bench/versions.json) from 0.8.0 to 7.1.2 compile the annotated and original [frame-count example](examples/legacy.ts) to identical JavaScript per version with comments stripped. Each output passes four behavior checks. See [raw results](bench/compat.csv). The checker uses its own TypeScript 5.9.3 parser and is type-checked with TypeScript 7.1.2. An old app needs no upgrade.

- We added contracts to [13 complete files from Ky, Radashi, Redux and es-toolkit](bench/historical/README.md). All 1,427 clean file and compiler pairs emitted identical JavaScript. The other 783 kept their existing diagnostics. All 13 files built on every tested release from 3.8.2 onward under the listed targets. Open **TS versions** in the offline report or run `bun bench/historical/sweep.ts 3.4.1` to try one release.
- A real [2014 TypeScript compiler file](https://github.com/microsoft/TypeScript/blob/85ead1e043a7c9102af81510166d865bcbc46de0/src/services/core/mathPrototype.ts) produced identical JavaScript on all 166 tested compilers that accepted the original. The four releases starting with 6.0.2 reject its old `module` syntax with TS1540 in both forms.
- For TS 0.8 projects, try `bun run check examples/ts08/invert.ts --legacy-bool`. [All five early versions](bench/legacy-bool.csv) from 0.8.0 to 0.9.0 accepted this historical primitive.
- These tests cover specific fixtures. Unsupported syntax elsewhere in an input file may still stop the standalone parser. See [the compatibility protocol](bench/README.md#historical-compilers).

Reproduce with `bun run compat` using Node and npm. The full matrix downloads historical compilers into isolated directories and can occupy about 6 GB. Compilation with comments preserved can change emitted comments and source maps.

## Production examples

[The benchmark](bench/production.ts) fetches complete source files by commit and verifies SHA-256 digests. Removing just the inserted comments must recover the original bytes. [Five runs](bench/results.json) cover 6 of 44 callable bodies in five selected files from five repositories. The two clamps are each checked twice.

| Source | What was checked |
| --- | --- |
| TypeScript compiler from 2014 | The two static methods in `module TypeScript` select the larger and smaller input. |
| VS Code and Three.js | Each clamp stays within ordered bounds, clips outside values and preserves inside values. Three.js is JavaScript with JSDoc. |
| date-fns | Hours convert to exact whole minutes through 71,582,788 hours without exceeding uint32. |
| Ky | A guard rejects NaN, negatives and non-numbers, and accepts positive infinity. |

`bun run demo` also refutes five tempting claims and replays each counterexample on the pinned declaration. For example, with value 0 and reversed bounds 2 and 1, VS Code returns 1 and Three.js returns 2. The failed contracts show why the ordering assumption matters. They do not establish upstream bugs.

## How many tokens does a contract take?

Across the [72 reviewed bodies](bench/tokens/comments.csv), the added comments took **3,942 source tokens**, with a median of **44.5**. Three.js `lerp` needed 47 for its endpoint conditions. Counting [whole files](bench/tokens/files.csv) instead gives a net increase of 3,947 tokens across the 61 files. Use **Proved contracts** in the offline report to filter by project or function.

Five bodies also translate to unsigned Rattle. Their comments took 378 tokens and their generated functions took 653. [How we counted](bench/README.md#production-contracts) explains the comparison and the separate five-function pilot. Agent time and inference costs remain unmeasured.

![Distribution of added comment tokens and comparison with five generated Rattle functions](bench/tokens/source-size.svg)

## Incremental TypeScript to Rattle migration

Start with one pure numeric function. Add `@requires` for caller obligations and `@ensures` for the result. Keep the existing app tests and type checks. Follow the [migration walkthrough](docs/migrate-typescript-to-rattle.md) or point an agent at [AGENTS.md](AGENTS.md).

MIT. Independent experimental project.
