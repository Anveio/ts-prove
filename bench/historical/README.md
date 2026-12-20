# TypeScript compatibility on production files

Adding contracts left JavaScript output identical in **1,427 of 1,427 clean comparisons**. Another 783 file and compiler pairs had existing errors. The original and annotated versions had matching exit statuses and diagnostic messages after normalization. None of those pairs counts as a clean build.

The [version list](../versions.json) spans TypeScript 0.8.0 to 7.1.2. All 13 files compiled cleanly on the 76 tested releases from 3.8.2 onward. Radashi’s `inRange` compiled as far back as 0.9.0. The four 0.8 versions rejected every modern file. For code from that era see [the separate legacy fixtures](../README.md#historical-compilers).

## Check your compiler

Run from the ts-prove checkout after `bun install --frozen-lockfile --ignore-scripts`. Use Bun with Node and npm on the path. We used Node 26. The first run downloads the pinned sources and requested compilers. It executes compiler CLIs with package install scripts disabled. It never runs the emitted modules.

```sh
bun run explore                                 # open .cache/analysis/explorer.html and select TS versions
bun bench/historical/sweep.ts 0.9.0 3.4.1 7.1.2  # any subset of the version list
bun bench/historical/sweep.ts --jobs 3           # full comparison with results.json
```

After `bun run compat`, use `TS_MATRIX=.tools/versions bun bench/historical/sweep.ts --offline --jobs 3` to reuse the compilers. The offline flag applies to npm only. Source files still need to be in the local cache for a disconnected run. Logs and fresh results go under `.cache/analysis/historical`. A full run with `--record` replaces the reference after all paired checks succeed.

## Earliest tested clean release by file

Each link opens the exact original revision. Each file compiled cleanly on every later release we tried. Click a version in the offline report for its flags and diagnostic codes.

| Project | Whole file | First clean | Clean pairs out of 170 |
| --- | --- | ---: | ---: |
| Ky | [source/utils/is.ts](https://github.com/sindresorhus/ky/blob/1feef4d0774c3704a5bf1e36f3c9f4e10367b72a/source/utils/is.ts) | 3.7.2 | 82 |
| Radashi | [src/array/isArrayEqual.ts](https://github.com/radashi-org/radashi/blob/3abe94b3660ae28caf9b7bf859a541b2fecea373/src/array/isArrayEqual.ts) | 2.0.0 | 147 |
| Radashi | [src/number/clamp.ts](https://github.com/radashi-org/radashi/blob/3abe94b3660ae28caf9b7bf859a541b2fecea373/src/number/clamp.ts) | 2.0.0 | 147 |
| Radashi | [src/number/inRange.ts](https://github.com/radashi-org/radashi/blob/3abe94b3660ae28caf9b7bf859a541b2fecea373/src/number/inRange.ts) | 0.9.0 | 166 |
| Redux | [src/compose.ts](https://github.com/reduxjs/redux/blob/82edd722b27385c2a42713d4ce4b30c8cf512b5b/src/compose.ts) | 3.1.1 | 109 |
| es-toolkit | [src/array/head.ts](https://github.com/toss/es-toolkit/blob/84ae12b596ffd2460eddc4f9691fa4cb44d886e2/src/array/head.ts) | 3.4.1 | 94 |
| es-toolkit | [src/bigint/clamp.ts](https://github.com/toss/es-toolkit/blob/84ae12b596ffd2460eddc4f9691fa4cb44d886e2/src/bigint/clamp.ts) | 3.2.1 | 101 |
| es-toolkit | [src/bigint/inRange.ts](https://github.com/toss/es-toolkit/blob/84ae12b596ffd2460eddc4f9691fa4cb44d886e2/src/bigint/inRange.ts) | 3.8.2 | 76 |
| es-toolkit | [src/bigint/max.ts](https://github.com/toss/es-toolkit/blob/84ae12b596ffd2460eddc4f9691fa4cb44d886e2/src/bigint/max.ts) | 3.4.1 | 94 |
| es-toolkit | [src/bigint/min.ts](https://github.com/toss/es-toolkit/blob/84ae12b596ffd2460eddc4f9691fa4cb44d886e2/src/bigint/min.ts) | 3.4.1 | 94 |
| es-toolkit | [src/bigint/sum.ts](https://github.com/toss/es-toolkit/blob/84ae12b596ffd2460eddc4f9691fa4cb44d886e2/src/bigint/sum.ts) | 3.8.2 | 76 |
| es-toolkit | [src/math/sum.ts](https://github.com/toss/es-toolkit/blob/84ae12b596ffd2460eddc4f9691fa4cb44d886e2/src/math/sum.ts) | 3.4.1 | 94 |
| es-toolkit | [src/predicate/isLength.ts](https://github.com/toss/es-toolkit/blob/84ae12b596ffd2460eddc4f9691fa4cb44d886e2/src/predicate/isLength.ts) | 2.0.0 | 147 |

## How to interpret the results

- [The script](sweep.ts) takes every import-free TypeScript module without file or type references from the [seven test-suite comparisons](../integration/README.md). It verifies each SHA-256 before and after adding 14 contract comments to the 13 files. There are no compatibility shims. The modules receive short, consistent filenames in a temporary directory.
- The two copies use the same CommonJS compiler settings. TypeScript 0.8.x and 0.9.0 already remove comments. Later releases get `--removeComments`. The target is the compiler default before 2.0, ES2015 through 3.7 and ES2020 starting with 3.8. BigInt literals in particular depend on the target. The first clean release reflects both the compiler and these flags.
- TypeScript 0.x runs one file at a time because some early compilers misattribute diagnostics when files are grouped. Later compilers receive independent modules together. We compare the exit status and diagnostic text after removing temporary paths and source coordinates, trimming and sorting lines. Files with errors are set aside from both copies. We repeat until the remaining modules build without errors.
- [Raw data](results.json) records the compiler options and SHA-256 of each clean JavaScript output or the diagnostic codes for a rejected file. A code of `legacy` means there was no recognized TS number. The `passes` field counts compiler pairs invoked, including retries after setting files aside.
- This tests comment placement and JavaScript emission for this sample. It cannot establish that all syntax from a given era is supported by the verifier or that a whole modern application runs on an old compiler. Builds that preserve comments or generate source maps can change. See [the proof checks](../corpus/README.md) and [language matrix](../../docs/support.md) for separate evidence about verification.
