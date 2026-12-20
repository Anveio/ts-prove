# ts-prove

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
bun run check examples/finite.ts
bun run check examples/rounding.ts --json  # intentional failure
```

For unsigned contracts, install Git, rustup and a native Rust build toolchain. Building the pinned AnTT checker takes several minutes the first time.

```sh
bun run setup:antt
bun run check examples/legacy.ts --require-rattle --expect 1 --expect-claims 2 --out .proofs
bun run demo
```

Point the checker at a file in another checkout with `bun run check ../app/src/range.ts`. No package, runtime wrapper, tsconfig change or compiler plugin goes in the app. Use `Z3` and `ANTT` for absolute paths to existing checker binaries.

## Which proof ran?

- **Z3** checks that the preconditions are satisfiable, that no allowed path throws and that each postcondition has no counterexample in the [binary64 model](https://smt-lib.org/theories-FloatingPoint.shtml). It models infinities, NaN, signed zero and rounding.
- **AnTT** also checks a witness, each branch, subtraction safety and intermediate bounds for the exact unsigned fragment. This is the proof checker from [Rattle](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt).
- **Native Rattle** verifies a generated, linked program on Linux x86-64. [The workflow](.github/workflows/verdict.yml) builds [the translated bodies](bench/generated.rt) with proofs enabled and an empty axiom list. It also checks that a broken return is rejected. Use `--native` with a bootstrapped `RATTLE_ROOT`. The `--require-rattle` flag requires translation and AnTT checks. Only `--native` runs the linked native build locally.
- **Emit** writes proof inputs for inspection. It runs no checker. The manifest labels the actual checks.

The parser and translation are trusted. Rattle checks its generated program. General floating-point and unknown-value contracts use Z3. A proof applies to the named body under its assumptions. It does not certify call sites, the whole repository, the TypeScript compiler or an arbitrary JavaScript runtime.

## Older TypeScript

[170 compiler versions](bench/versions.json) from 0.8.0 to 7.1.2 compile the annotated and original [frame-count example](examples/legacy.ts) to identical JavaScript per version with comments stripped. Each output passes four behavior checks. See [raw results](bench/compat.csv). The checker uses its own parser and is type-checked with TypeScript 7.1.2. An old app needs no upgrade.

Reproduce with `bun run compat` using Node and npm. The full matrix downloads historical compilers into isolated directories and can occupy about 6 GB. Compilation with comments preserved can change emitted comments and source maps.

## Production examples

[The benchmark](bench/production.ts) fetches complete source files by commit and verifies SHA-256 digests. Removing just the inserted comments must recover the original bytes. [Five runs](bench/results.json) cover six distinct functions in five repositories. The two clamps are each checked twice.

| Source | What was checked |
| --- | --- |
| TypeScript compiler from 2014 | The two static methods in `module TypeScript` select the larger and smaller input. |
| VS Code and Three.js | Each clamp stays within ordered bounds, clips outside values and preserves inside values. Three.js is JavaScript with JSDoc. |
| date-fns | Hours convert to exact whole minutes through 71,582,788 hours without exceeding uint32. |
| Ky | A guard rejects NaN, negatives and non-numbers, and accepts positive infinity. |

`bun run demo` also refutes five tempting claims. For example, with value 0 and reversed bounds 2 and 1, VS Code returns 1 and Three.js returns 2. The failed contracts show why the ordering assumption matters. They do not establish upstream bugs.

## Incremental TypeScript to Rattle migration

Start with one pure numeric function. Add `@requires` for caller obligations and `@ensures` for the result. Keep the existing app tests and type checks. See [the agent guide](AGENTS.md) for the accepted subset and proof workflow.

MIT. Independent experimental project.
