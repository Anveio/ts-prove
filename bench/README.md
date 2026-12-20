# Benchmarking annotation-only verification

For the larger experiment, see [coverage across 32 repositories](../docs/production-coverage.md) and the [reproduction protocol](corpus/README.md). The smaller benchmark below tests historical compatibility and migrations into Rattle.

[Fixture definitions](fixtures.ts) identify each full file by commit and SHA-256. The harness adds only JSDoc comments. It removes those exact comments and checks the original hash before verification. Source files stay in a local cache. The upstream projects do not have to adopt this tool.

## Local proof checks

Six of 44 callable bodies in five selected source files receive 34 postcondition checks under eight function/domain combinations. A callable is a function-like TypeScript AST node with a body, including callbacks and methods. This counts 2/2 in the 2014 file, 1/1 in date-fns, 1/11 in VS Code, 1/23 in Three.js and 1/7 in Ky. Each file is counted once, regardless of how many domains are checked. The figures describe these files only.

Every pair also emits identical JavaScript in a separate TypeScript 5.9.3 transpilation with comments removed. The [edit checks](check-edit.ts) confirm that the Three.js JSDoc still gives all three parameters the type `number`. They do not build the surrounding applications.

The two clamps appear twice to distinguish all finite numbers from a discrete unsigned domain. Every row checks that the preconditions admit an input. The 20 integer postconditions also pass AnTT. The linked Rattle build runs separately.

| Pinned code | Domain | Postconditions | Checkers | Median |
| --- | --- | ---: | --- | ---: |
| [TypeScript 2014, max and min](https://github.com/microsoft/TypeScript/blob/85ead1e043a7c9102af81510166d865bcbc46de0/src/services/core/mathPrototype.ts#L5-L11) | uint32 | 8 | Z3, AnTT | 517 ms |
| [VS Code, clamp](https://github.com/microsoft/vscode/blob/281d13b6dbb0010824c5a15b782d9f71639e9008/src/vs/base/common/numbers.ts#L8-L10) | ordered uint32 bounds | 5 | Z3, AnTT | 594 ms |
| [Three.js, clamp](https://github.com/mrdoob/three.js/blob/3927a1ffcee160651548290b611850d55962bc1b/src/math/MathUtils.js#L43-L47) | ordered uint32 bounds | 5 | Z3, AnTT | 575 ms |
| [date-fns, hoursToMinutes](https://github.com/date-fns/date-fns/blob/a9739fb3e5384a810e90d7376446f6d84ecc5029/pkgs/core/src/hoursToMinutes/index.ts#L20-L22) | whole hours from 0 to 71,582,788 | 2 | Z3, AnTT | 417 ms |
| VS Code, clamp | finite values and ordered finite bounds | 5 | Z3 | 269 ms |
| Three.js, clamp | finite values and ordered finite bounds | 5 | Z3 | 257 ms |
| [Ky, isNonNegativeNumber](https://github.com/sindresorhus/ky/blob/1feef4d0774c3704a5bf1e36f3c9f4e10367b72a/source/utils/is.ts#L8) | numbers plus a non-number case | 4 | Z3 | 30 ms |

[Raw timings](results.json) are five sequential runs per row on macOS arm64 with Bun 1.5.0 and Z3 4.15.4. Timings include parsing the entire file, translation, launching checkers and proof checks. They exclude setup, fetching, patching, edit comparisons, native compilation and counterexample replay. Timing varies with the formula. The separate `frameCount` round-trip claim took around 35 seconds on this machine. A solver timeout fails the run.

## Counterexamples

The harness checks for a specific refutation and then [runs the pinned declaration](replay.ts) with those inputs in a separate JS context. Only these fixed benchmark inputs execute upstream code. Each observed return matched the solver.

| Tempting statement | Input | Actual result |
| --- | --- | --- |
| VS Code always returns a value inside the given range | value 0, min 2, max 1 | 1 |
| Three.js always returns a value inside the given range | value 0, min 2, max 1 | 2 |
| Ky's guard guarantees finiteness | `Infinity` | `true` |
| The old compiler's max agrees with `Math.max` even under `Object.is` | `-0` and `+0` | `-0`, whereas `Math.max` yields `+0` |
| The next whole hour still fits in 32 bits of minutes | 71,582,789 hours | 4,294,967,340 minutes |

These are false specifications. For instance, neither clamp can satisfy both inequalities for reversed bounds. The workloads were selected to exercise supported constructs and do not estimate coverage across all files or the frequency of bugs.

## Source size

![Source tokens](source-tokens.svg)

[Counts](source-tokens.csv) use `o200k_base` separately for each [inserted comment](comments.json) and its complete [generated Rattle function](generated.rt), including contracts. Existing code is retained on the TypeScript side. The comparison excludes the harness, generated proof files, demo, self-check and driver. The observed difference is 189 source tokens, or 35.3% of the generated source. A hand-written Rattle implementation can differ in size.

No agent trials or whole-library rewrites are included. Measuring time or inference savings would require matching tasks, models, prompts, tools, budgets and acceptance tests. Include failed attempts and tool output on both sides.

## Historical compilers

[The matrix](versions.json) pins 170 npm versions of the form `major.minor.patch`. [compat.ts](compat.ts) installs each outside the app with install scripts disabled and uses Node 26 to invoke that compiler. Each input and its annotated form use the same filename, CommonJS settings and compiler. TypeScript 0.8.x and 0.9.0 already strip comments. Later versions get `--removeComments`. The script compares JS bytes within each version before executing the identical output.

| Input | Identical output | Runtime checks | Scope |
| --- | ---: | ---: | --- |
| [Frame count](../examples/legacy.ts) | 170/170 | 680 | 0.8.0 through 7.1.2 |
| [Two methods in a 2014 internal module](compat.csv) | 166/166 compatible baselines | 1,328 | 0.8.0 through 5.9.3 |
| [Historical bool](legacy-bool.csv) | 5/5 | 10 | 0.8.0 through 0.9.0 |

The 2014 file has a reference to the rest of the compiler. The isolated compile resolves it to an empty file because these methods use only built-ins. TypeScript 6.0.2, 6.0.3, 7.0.2 and 7.1.2 return TS1540 for the original and annotated files. They are recorded explicitly in the [CSV](compat.csv). This tests compatibility of the edits. It does not test the old compiler on its original OS or verify all projects written in that dialect.

The [production-file comparison](historical/README.md) uses the same 170 compilers on 13 complete modern files. It compares emitted JavaScript or pre-existing diagnostics for 2,210 file and compiler pairs. See the **TS versions** tab in `bun run explore` for per-release results.

## Reproduction

After the [Bun setup](../README.md#try-it-on-bun), run from the repo root.

```sh
bun run demo                  # one run and the five negative controls
bun run demo --record         # five runs per row and update raw data
bun bench/native.ts           # derive the Rattle program and check for drift
bun run compat                # the historical compiler matrix
bun run compat --bool-only    # only the earliest five bool fixtures
bun run compat --record       # also replace both compatibility CSVs
```

For optional token counts, install `tiktoken==0.14.0` in a Python environment and run `python3 bench/size.py`. The [native workflow](../.github/workflows/verdict.yml) verifies the linked program and deliberately replaces one reachable return with zero. Both a successful clean build and rejection at the expected return proof are required.
