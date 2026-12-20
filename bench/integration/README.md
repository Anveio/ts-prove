# What the tests and proofs caught

We checked [seven deliberate source edits](changes.ts) on pinned upstream code. All seven change behavior. We made them only in local copies. Our existing contracts rejected six edits. The selected upstream tests rejected three. Four edits passed all the selected tests but failed a proof. The tests also caught a missing requirement in one of our specifications.

**This is an illustrative comparison.** We selected examples by hand and inspected some tests while choosing edits. These counts cannot estimate how often tests or proofs detect real bugs. No timing or agent-token comparison was performed.

## An algebraic refactor that breaks an endpoint

The [original Three.js interpolation](https://github.com/mrdoob/three.js/blob/3927a1ffcee160651548290b611850d55962bc1b/src/math/MathUtils.js#L117) computes `(1 - t) * x + t * y`. Rewriting that as `x + (y - x) * t` preserves the formula over the reals. With finite JavaScript numbers, `y - x` can overflow. Try `x = 1e308`, `y = -1e308` and `t = 0`. The edited copy returned `NaN` where the original returned `1e308`. The [upstream endpoint test](https://github.com/mrdoob/three.js/blob/3927a1ffcee160651548290b611850d55962bc1b/test/unit/src/math/MathUtils.tests.js#L55) uses small inputs.

```js
/**
 * @requires Number.isFinite(x) && Number.isFinite(y) && (t === 0 || t === 1)
 * @ensures t !== 0 || result === x
 * @ensures t !== 1 || result === y
 */
```

Both conditions hold for the original expression. These claims concern the endpoints only. Strict equality treats both signs of zero as equal. The code in [the benchmark](../corpus/cases.ts) predates the edits. The verified properties are our specifications for these examples.

## Paired observations

The first two runs used the original files and copies with only the added contracts. Names, multiplicities and statuses matched for every test. We added 63 postconditions on 19 bodies in 16 files. The last run kept those comments and applied one deliberate code edit per project.

| Tested project and scope | Passing on each unchanged implementation | Edit | Test failures after edit | Existing proof |
| --- | ---: | --- | ---: | --- |
| [Three.js core QUnit](https://github.com/mrdoob/three.js/blob/3927a1ffcee160651548290b611850d55962bc1b/test/unit/UnitTests.html) | 2,163 | Rewrite `lerp` using a difference | 0 | Refuted at the endpoint |
| [Reselect](https://github.com/reduxjs/reselect/tree/0b05892b9f4ff2433271fce4dd898871b878de68/test) runtime tests | 402 | Replace `===` with `Object.is` | 0 | Refuted for `NaN` |
| [Ky retry decisions](https://github.com/sindresorhus/ky/blob/1feef4d0774c3704a5bf1e36f3c9f4e10367b72a/test/retry-decisions.ts) | 20 | Drop the null check in `isObject` | 0 | Refuted for `null` |
| [Redux](https://github.com/reduxjs/redux/tree/82edd722b27385c2a42713d4ce4b30c8cf512b5b/test) runtime tests | 82 | Coalesce nullish input in an empty composition | 0 | Refuted for `null` |
| [Radashi](https://github.com/radashi-org/radashi/tree/3abe94b3660ae28caf9b7bf859a541b2fecea373/tests) runtime tests | 880 | Include the upper end of `inRange` | 2 | Refuted at equal bounds |
| [is](https://github.com/sindresorhus/is/blob/e9c026c611c1160eaad50da00be4e676b626018f/test/test.ts) Node tests | 118 | Keep only a `typeof` test for a finite number | 2 | Refuted for `NaN` |
| [es-toolkit](https://github.com/toss/es-toolkit/tree/84ae12b596ffd2460eddc4f9691fa4cb44d886e2/src) source specs | 5,343 | Replace `isSafeInteger` with `isInteger` | 8 | All three existing claims held |
| **Total** | **9,008** | **7 edits** | **12 failing tests** | **6 edits rejected** |

Three skips and four TODOs were unchanged. The count of 9,008 excludes both. Ky covers only one offline test file. The Three.js core run excludes the add-ons suite. The other runs exclude lint, coverage enforcement, type-only test suites and distribution builds. A green suite can mean it never executed the affected path. We did not measure per-test coverage.

**The es-toolkit result matters.** Our three original conditions require accepted inputs to be nonnegative integers and zero to be accepted. They say nothing about an upper bound. Its own [test](https://github.com/toss/es-toolkit/blob/84ae12b596ffd2460eddc4f9691fa4cb44d886e2/src/predicate/isLength.spec.ts) supplies `Number.MAX_SAFE_INTEGER + 1`. We then added `@ensures !result || Number.isSafeInteger(value)`. The unchanged implementation proved it and the edit failed. We keep that later check separate from the six original detections.

## Ky lint and distribution

Ky has two [next-line lint directives](https://github.com/sindresorhus/ky/blob/1feef4d0774c3704a5bf1e36f3c9f4e10367b72a/source/utils/is.ts#L1) before the guards in this experiment. Placing the contracts between the directives and the declarations caused two XO errors and two unused-directive warnings in the file. We kept both original lines together by moving each contract above the directive. The [insertion helper](../fixtures.ts) now does this, and the [regression tests](../../tests/corpus.test.ts) cover combinations with JSDoc and CRLF line endings.

We ran a separate local comparison with the pinned Ky `source` tree, its [package configuration](https://github.com/sindresorhus/ky/blob/1feef4d0774c3704a5bf1e36f3c9f4e10367b72a/package.json) and [distribution config](https://github.com/sindresorhus/ky/blob/1feef4d0774c3704a5bf1e36f3c9f4e10367b72a/tsconfig.dist.json). We used Node 26.15.1, XO 1.2.3, TypeScript 5.9.3, `@sindresorhus/tsconfig` 8.1.0, `@types/node` 25.3.0 and `@type-challenges/utils` 0.1.1. Each command ran on both the original tree and the corrected comment-only copy in clean output directories.

| Command | Observation |
| --- | --- |
| `xo --no-cache source` | Both exited successfully with the same seven existing warnings. The annotated file was clean. |
| `tsc -p tsconfig.dist.json` | Both passed. Of 93 outputs, `utils/is.js`, `utils/is.d.ts` and `utils/is.js.map` changed. The config preserves comments and embeds source. |
| `tsc -p tsconfig.dist.json --removeComments --sourceMap false --inlineSources false` | All 31 JavaScript files and 31 declarations matched byte for byte. |

[The recorded file hashes and exit statuses](ky-build.json) cover this local run. They include the original and annotated source identities, dependency versions and each emitted file. These are separate checks on Ky’s source directory. The runtime count in the table above covers only its retry-decision suite.

## Reproduce the solver comparison

From [a prepared checkout](../../README.md#try-it-on-bun), run these commands with Bun and Z3.

```sh
bun run lerp
bun run edits
```

[The runner](edits.ts) checks the original file hash and requires one unique substitution. It verifies the original, checks the edit, and requires the expected failed postcondition or full successful proof. It independently replays the returned solver model and a simpler input through TypeScript 5.9.3 and 7.1.2 using QuickJS in WebAssembly. A parse error, empty precondition, unsupported expression, unknown verdict or missing witness fails the run. No upstream tests or application modules are executed by these commands.

[Solver records](edits.json) identify the source, altered file hash, checked obligations, counterexample and post hoc specification. Inspect the exact `.smt2` files under `.cache/analysis/edits`. The seven examples use the JavaScript model and Z3. The [native Rattle checks](../../.github/workflows/verdict.yml) are a separate unsigned subset.

## Reproduce the upstream runs

These optional runs execute third-party test code. Use a disposable checkout without secrets or access to production data. Setup reads GitHub and npm, fetches the [pinned revisions](../corpus/pins.json) and installs only the separate [locked test tools](locks) with lifecycle scripts disabled. No dependencies from these runs go into your application. The ordinary CI verification runs the solver comparison only.

We used macOS arm64, Bun 1.5.0, Node 26.15.1, Node 24.7.0 for the enum syntax in `is`, and headless Chrome 159.0.8154.108. Supply npm, Git, Node and Chrome. Set `NODE_BINARY` or `CHROME` to override executable paths. Use a filesystem with symlink support.

```sh
export NODE24=/absolute/path/to/node-24
bun bench/integration/apps.ts --run-upstream-tests three
bun bench/integration/apps.ts --run-upstream-tests
```

[The harness](apps.ts) builds three fresh trees in a temporary directory. It checks that each inserted comment is removable byte for byte and the new bodies parse with the intended claims. The Node runs use a minimal environment. On macOS an additional sandbox blocks networking and restricts user-file access. On other hosts provide isolation externally. In Chrome, [Playwright](browser.mjs) serves the pinned sources, image fixture and QUnit 2.25.0 locally and blocks other requests. Of 1,031 resources loaded per copy, only the edited `MathUtils.js` changed. No credentials or live HTTP APIs are needed for the tests.

[Application observations](apps.json) retain per-file hashes, test-list digests, failures and exclusions. Each digest covers the sorted list of test identifiers and statuses including repeated names. The runner compares the complete lists in memory, rejects new exclusions and unexpected execution failures, and records local evidence under `.cache/analysis/apps.json`. A candidate explanation for an upstream failure still needs validation in the relevant application.
