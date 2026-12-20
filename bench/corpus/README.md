# Production compatibility

The inventory measures the fraction of callable bodies the front end can translate. The proof suite checks particular properties of a smaller selection. A project can parse cleanly and still contain thousands of bodies with effects the checker cannot interpret.

## Reproduce

From a ts-prove checkout with Bun, Git, Z3 and AnTT set up as in the [main README](../../README.md), run

```sh
bun run corpus:emit
bun run corpus:prove ky pixi/isPow2
bun run corpus:prove --out .proofs/production
bun run corpus:fetch
bun run corpus:scan
bun run corpus:syntax
bun run corpus:compile
bun run corpus:runtime
bun run corpus:audit
```

The first three commands need only the [selected files](files.json). Each file is fetched by commit and checked by SHA-256. The remaining commands use a much larger set of production trees under `.cache/corpus`. Run them in order. The fetcher never installs packages from those repositories. Inventory only parses source. Each selected blob must match its Git object ID. The [pins](pins.json) specify exactly which roots count. The denominator excludes declaration files, conventionally named tests, examples, dependencies, distribution directories, compiled bundles and minified JavaScript as defined in [scan.ts](../../src/scan.ts). It includes every function-like body under the remaining roots, including callbacks, constructors and accessors. Nested bodies count separately. No upstream application builds are implied.

## Read the measurements

- [Original inventory](baseline.json) and [current inventory](current.json) have the same files and denominator. The old front end comes from a hash-checked copy of `f1221fd`. The harness exposes its private parser and supplies one inert predicate to satisfy that API. No proof is credited for that predicate. The inventory counts a candidate when the body translator returns an expression. A candidate may still lack a useful specification or a successful solver result.
- Each snapshot records source and inventory digests. Per-body rows under `.cache/analysis` give file, line, column, declaration, features and the first blocking reason. Feature counts overlap. A body with a language feature can translate even if a particular occurrence is unreachable or unused. This is not a conformance claim for the feature.
- [Placement](placement.json) adds one inert, unique comment to each candidate in memory, all at once within each file. It requires unchanged translations and rejects collisions. No such marker enters the proof totals.
- [Full-file compilation](compile.json) compares every file containing a marker, both with and without all markers. TypeScript 5.9.3 and 7.1.2 each transpile with ES2022, ES modules, JSX preserved, comments removed and no dependency resolution. A changed output or diagnostic code list fails the run. An unchanged diagnostic from Three.js's original `LoopNode~ObjectParams` JSDoc is reported separately.
- [Engine replay](runtime.json) extracts candidate parameter lists, executable bodies and the file-local literals and helpers used on the tested paths. It omits surrounding modules, type-only headers and bindings, and compiles the wrappers as scripts using both TypeScript versions. Each distinct output runs in its own [QuickJS WebAssembly](https://github.com/justjake/quickjs-emscripten) context with no app modules or host functions. The comparison distinguishes both zeros, unpaired surrogates, primitive tags, member order, repeated references and input identities. Thrown paths are checked only for abrupt completion. Paths past the unroll budget are excluded and reported. This exercises isolated functions, not a complete application or its dependency graph.
- [Differential tests](differential.json) compare ground SMT terms with an [independent concrete evaluator](evaluator.ts) for each candidate. That evaluator walks the original TypeScript syntax and uses JS operations on inert values. The checker and oracle share the parser and selection of input types. Diagonal, rotated and reversed boundary samples exercise signed zeros, NaN, unpaired UTF-16 surrogates, primitive and reference tags. Each sample must satisfy all type restrictions, match its result under `Object.is`, throw or exceed the loop budget as predicted. These are finite translation regression tests. A matched throw or exceeded bound would still fail a normal-return proof.
- [Syntax probes](conformance.json) cover 5,892 TypeScript conformance fixtures including deliberately invalid programs. The probe splits virtual files, excludes declarations and non-source inputs and compares parser diagnostics with TypeScript 7.1.2 transpilation diagnostics under fixed compiler options. It compares comment-free output before and after marking candidates on clean inputs. Twelve units contain ambiguous duplicate names. Their 71 positions are checked individually. This exercises the standalone tool and does not run Microsoft's semantic conformance harness.
- [Production cases](cases.ts) give the exact added preconditions and postconditions, along with a reachable extra condition and one false strengthening per body. [Recorded results](proofs.json) link to the original lines. Each precondition domain must be nonempty. An invalid parse, missing model, timeout, empty domain or failed return check fails the benchmark. Each false postcondition must produce a concrete counterexample. Only those reviewed declarations and their listed helpers run in the separate Bun replay. The runtime result must agree on primitive values and the modeled identities and members of returned data, satisfy the positive predicates and falsify the extra one.
- `corpus:emit` compares the complete original and edited files with both real compiler CLIs in transpile-only mode, without comments or project dependency resolution. Removing exactly the inserted JSDoc must also restore every original byte. This does not type-check dependencies or establish that the upstream tests pass.
- The [second Rattle program](translated.rt) covers only rows marked `translation`. [Native CI](../../.github/workflows/verdict.yml) regenerates its bytes, checks the pinned compiler and verifies the linked program. General numbers, strings, tagged values and BigInt use Z3. No native status is inferred from generating source.

A failed stronger claim is evidence about the proposed specification. For example, PixiJS `isPow2(0.5)` returns `true`. A caller expecting integer validation needs an explicit integer check. This does not establish an upstream defect.

## Review changes

Review source changes, the proof obligations and the negative controls before updating snapshots. Regenerate with `bun bench/corpus/measure.ts --record` and `bun bench/corpus/prove.ts --record`. A new inventory protocol also requires regenerating the historical comparison with `--baseline --record`. Keep project roots fixed for any before-and-after comparison.
