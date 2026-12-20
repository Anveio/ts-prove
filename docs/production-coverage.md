# Production TypeScript verification coverage

Across 32 repositories, the translator accepted **7,784 of 241,944 bodies (3.22%)** without extra data assumptions. The same input files gave 147 candidates at [the initial revision](https://github.com/Anveio/ts-prove/tree/f1221fdb68dda3018299894f08e22683895771e6). Translation is a prerequisite for a proof. It says nothing by itself about whether a useful guarantee holds.

![First translation blockers and composition of accepted bodies](coverage.svg)

## What passed

| Check | Result | Scope |
| --- | --- | --- |
| [Source inventory](../bench/corpus/current.json) | 15,341 files, 3,813,389 lines, zero parse failures | Selected implementation roots with callbacks and nested bodies counted separately. |
| [Property checks](../bench/corpus/proofs.json) | 216 postconditions on 72 reviewed bodies, 72 false controls reproduced | Explicit preconditions. Includes 5 native translations. |
| [Explicit signatures](signatures.md) | 146 predicates and 1,283 ordinary returns proved | 45 branch or return-value counterexamples reproduced in both compiler outputs. Throws and loop limits are separate. |
| [Numeric stress test](../bench/corpus/finite.json) | 287 of 401 proved finite on finite numeric inputs | 82 nonfinite results, 16 throws, 16 loop limits, 0 unknown. Many APIs impose stronger input requirements. |
| [Differential tests](../bench/corpus/differential.json) | 206,730 inputs matched ground SMT evaluation | 202,059 normal returns, 4,460 throws, 211 past the loop budget. |
| [Engine replay](../bench/corpus/runtime.json) | 413,038 executions matched across two compilers | Extracted bodies in QuickJS. Excludes 211 over-budget inputs per compiler. |
| [File emit](../bench/corpus/compile.json) | 3,182 files, 6,363 clean pairs, 1 unchanged diagnostic pair | ES2022 with comments removed. No project type-checking in this step. |
| [Strict builds](../bench/corpus/builds.json) | 20 clean pairs, 6 with unchanged original diagnostics | 3,060 JS files and the same number of declarations identical after comment removal. |
| [TypeScript syntax suite](../bench/corpus/conformance.json) | 5,892 fixtures, 7,320 source units, 0 emit changes | Deliberately invalid inputs included. This runs a syntax and placement probe. |

The experiments overlap. Adding their successful bodies would double-count functions. [The protocol](../bench/corpus/README.md) lists selection rules, model assumptions, dependencies and commands. These results do not certify a whole repository, test deployed call paths, or measure agent time or tokens.

## Each pinned source tree

microsoft/vscode contributes 78.32% of bodies. Excluding that tree, 1,995 of 52,455 translated (3.80%). The median of 33 snapshot rates is 4.29%. Each row links to its exact revision. The [root list](../bench/corpus/pins.json) specifies which directories were included.

The first two candidate columns compare the initial and current translators. **Declarations** counts verified explicit predicate and return annotations. **Cases** counts selected hand-specified bodies. **Claims** counts their postconditions. Additional contracts can unlock bodies absent from the inventory.

| Project | Files | Bodies | Original | Current | Share | Declarations | Cases | Claims |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [microsoft/vscode](https://github.com/microsoft/vscode/tree/281d13b6dbb0010824c5a15b782d9f71639e9008) | 7,685 | 189,489 | 74 | 5,789 | 3.06% | 1,153 | 5 | 15 |
| [microsoft/TypeScript](https://github.com/microsoft/TypeScript/tree/c63de15a992d37f0d6cec03ac7631872838602cb) | 77 | 11,076 | 6 | 101 | 0.91% | 12 | 2 | 6 |
| [vercel/next.js](https://github.com/vercel/next.js/tree/b1679ee0ad739f501a3624fdbfa9fe0a5a7c7b9d) | 1,656 | 11,777 | 7 | 538 | 4.57% | 60 | 6 | 20 |
| [angular/angular](https://github.com/angular/angular/tree/8fcdd696dbbdf86276eeb8afe25413fa11e76115) | 410 | 2,858 | 3 | 95 | 3.32% | 13 | 1 | 4 |
| [vuejs/core](https://github.com/vuejs/core/tree/f6d7e14af7f5c581dff512dc510a6b3be4de25fa) | 78 | 1,038 | 0 | 15 | 1.45% | 2 | 1 | 2 |
| [honojs/hono](https://github.com/honojs/hono/tree/d21b2d8711dc2f88e45d86bf0fdbc0d910288965) | 156 | 1,162 | 1 | 43 | 3.70% | 3 | 1 | 3 |
| [colinhacks/zod](https://github.com/colinhacks/zod/tree/a68a1aee7b3b4c189bac19680dd6f0a1ac9e9e9f) | 21 | 1,028 | 0 | 41 | 3.99% | 4 | 1 | 2 |
| [date-fns/date-fns](https://github.com/date-fns/date-fns/tree/a9739fb3e5384a810e90d7376446f6d84ecc5029) | 1,335 | 1,232 | 3 | 37 | 3.00% | 27 | 4 | 12 |
| [sindresorhus/ky](https://github.com/sindresorhus/ky/tree/1feef4d0774c3704a5bf1e36f3c9f4e10367b72a) | 31 | 178 | 1 | 11 | 6.18% | 2 | 2 | 7 |
| [mrdoob/three.js](https://github.com/mrdoob/three.js/tree/3927a1ffcee160651548290b611850d55962bc1b) | 766 | 6,265 | 5 | 416 | 6.64% | 0 | 2 | 4 |
| [pixijs/pixijs](https://github.com/pixijs/pixijs/tree/faa85b9db4656c4cfcca7ad21a2d0049b18ff85b) | 750 | 3,811 | 2 | 103 | 2.70% | 43 | 6 | 19 |
| [TanStack/query](https://github.com/TanStack/query/tree/40991b1632e48d50b43c0016fdf4253bd78bc62e) | 23 | 438 | 0 | 8 | 1.83% | 0 | 1 | 3 |
| [immerjs/immer](https://github.com/immerjs/immer/tree/f7ed8c8f61d4bff2b91ad4876dcd36b4514ed8bc) | 16 | 190 | 0 | 13 | 6.84% | 2 | 1 | 3 |
| [reduxjs/redux](https://github.com/reduxjs/redux/tree/82edd722b27385c2a42713d4ce4b30c8cf512b5b) | 17 | 46 | 0 | 1 | 2.17% | 0 | 1 | 2 |
| [pmndrs/zustand](https://github.com/pmndrs/zustand/tree/e76346b36c1e29e4de747996748fda3b22cda6d9) | 15 | 120 | 0 | 5 | 4.17% | 0 | 1 | 2 |
| [gvergnaud/ts-pattern](https://github.com/gvergnaud/ts-pattern/tree/05e20b6698228090ed3d86039db75a81eca2a673) | 20 | 184 | 1 | 13 | 7.07% | 6 | 1 | 3 |
| [toss/es-toolkit](https://github.com/toss/es-toolkit/tree/84ae12b596ffd2460eddc4f9691fa4cb44d886e2) | 856 | 1,225 | 18 | 80 | 6.53% | 32 | 8 | 28 |
| [remotion-dev/remotion](https://github.com/remotion-dev/remotion/tree/f7bf0e882db6f7b06e0069bb418c6792f1ec2473) | 261 | 1,816 | 12 | 133 | 7.32% | 22 | 4 | 13 |
| [ReactiveX/rxjs](https://github.com/ReactiveX/rxjs/tree/aa809af2ec0a51475253c9be17aeb42e1206215e) | 123 | 717 | 0 | 22 | 3.07% | 1 | 1 | 3 |
| [vitejs/vite](https://github.com/vitejs/vite/tree/e89f649086e1fe3b5a8fa73185bffafdae01ed41) | 141 | 2,650 | 0 | 90 | 3.40% | 6 | 3 | 9 |
| [nestjs/nest](https://github.com/nestjs/nest/tree/5c944ceeb8eda6a2753b09dee5e712dd0cca1bdf) | 415 | 2,202 | 2 | 81 | 3.68% | 9 | 1 | 2 |
| [trpc/trpc](https://github.com/trpc/trpc/tree/cc244082da130563811707d8d3bd0bbfef1c99dd) | 77 | 590 | 0 | 34 | 5.76% | 2 | 2 | 6 |
| [sindresorhus/is](https://github.com/sindresorhus/is/tree/e9c026c611c1160eaad50da00be4e676b626018f) | 3 | 229 | 5 | 14 | 6.11% | 10 | 2 | 7 |
| [sindresorhus/p-queue](https://github.com/sindresorhus/p-queue/tree/7f272ab5ff2254c0dc2537b7977e88ede1cd55e8) | 5 | 99 | 0 | 4 | 4.04% | 0 | 2 | 2 |
| [d3/d3-array](https://github.com/d3/d3-array/tree/24c015e4d894ee44af6cf6a2cc9e300b1885b0d9) | 61 | 140 | 1 | 6 | 4.29% | 0 | 1 | 2 |
| [radashi-org/radashi](https://github.com/radashi-org/radashi/tree/3abe94b3660ae28caf9b7bf859a541b2fecea373) | 167 | 340 | 2 | 28 | 8.24% | 11 | 3 | 12 |
| [floating-ui/floating-ui](https://github.com/floating-ui/floating-ui/tree/799dfa3c01a50f6e777ea5bf543e5d9865f4cc9c) | 17 | 100 | 0 | 5 | 5.00% | 0 | 3 | 8 |
| [pmndrs/react-spring](https://github.com/pmndrs/react-spring/tree/40c3ce882117b05f8f597e00026ba385d218bc04) | 32 | 154 | 2 | 11 | 7.14% | 3 | 2 | 6 |
| [reduxjs/reselect](https://github.com/reduxjs/reselect/tree/0b05892b9f4ff2433271fce4dd898871b878de68) | 13 | 45 | 0 | 5 | 11.11% | 0 | 1 | 3 |
| [lit/lit](https://github.com/lit/lit/tree/42d7d267dfecb5aeb5c72207a162b42027f9961a) | 47 | 294 | 0 | 19 | 6.46% | 1 | 1 | 2 |
| [effector/effector](https://github.com/effector/effector/tree/a886579005b8df2691297f41d7d0a84de42de839) | 52 | 279 | 0 | 14 | 5.02% | 0 | 1 | 4 |
| [microsoft/tslib](https://github.com/microsoft/tslib/tree/946f2364fcd9acaf09d97f5aae72e0b8f9871fae) | 1 | 85 | 0 | 1 | 1.18% | 0 | 1 | 2 |
| [microsoft/TypeScript (2014)](https://github.com/microsoft/TypeScript/tree/85ead1e043a7c9102af81510166d865bcbc46de0) | 14 | 87 | 2 | 8 | 9.20% | 5 | 0 | 0 |

## Strict multi-file builds

The compiler sees the same source graph before and after inserting 364 comments, including 29 real proof contracts. These [strict build profiles](../bench/corpus/builds.ts) use pinned compiler versions and real dependencies. They do not invoke upstream packaging, test or deployment scripts. For a clean pair both file names and contents must match. For an unsuccessful build every diagnostic must remain identical. A pre-existing error receives no build credit.

| Project | TS files | 5.9.3 | 7.1.2 |
| --- | ---: | --- | --- |
| microsoft/TypeScript | 77 | 37 original errors | 37 original errors |
| honojs/hono | 156 | Identical JS and declarations | Identical JS and declarations |
| date-fns/date-fns | 1,334 | 132 original errors | Identical JS and declarations |
| sindresorhus/ky | 31 | Identical JS and declarations | Identical JS and declarations |
| TanStack/query | 23 | Identical JS and declarations | Identical JS and declarations |
| immerjs/immer | 16 | 9 original errors | 9 original errors |
| reduxjs/redux | 17 | Identical JS and declarations | Identical JS and declarations |
| gvergnaud/ts-pattern | 20 | Identical JS and declarations | Identical JS and declarations |
| toss/es-toolkit | 856 | Identical JS and declarations | 4 original errors |
| sindresorhus/is | 3 | Identical JS and declarations | Identical JS and declarations |
| sindresorhus/p-queue | 5 | Identical JS and declarations | Identical JS and declarations |
| radashi-org/radashi | 167 | Identical JS and declarations | Identical JS and declarations |
| reduxjs/reselect | 13 | Identical JS and declarations | Identical JS and declarations |

## Where translation stopped

Only the first reason per rejected body is counted. Removing it can expose another blocker. The [executable language matrix](support.md) tests individual features with positive and negative examples.

| First reason | Bodies | Share of rejected bodies |
| --- | ---: | ---: |
| `expression/CallExpression` | 49,638 | 21.20% |
| `expression/property` | 30,684 | 13.10% |
| `nonlocal` | 28,190 | 12.04% |
| `async-generator-decorator` | 24,002 | 10.25% |
| `statement/ExpressionStatement` | 22,502 | 9.61% |
| `expression/ThisKeyword` | 21,972 | 9.38% |
| `parameter-shape` | 16,039 | 6.85% |
| `declaration/Constructor` | 12,106 | 5.17% |
| `other-unsupported` | 7,420 | 3.17% |
| `expression/ArrowFunction` | 5,977 | 2.55% |
| `expression/NewExpression` | 4,257 | 1.82% |
| `operand-type` | 3,666 | 1.57% |
| `local-declaration` | 1,812 | 0.77% |
| `assignment` | 1,448 | 0.62% |
| `declaration/SetAccessor` | 1,113 | 0.48% |
| `return-shape` | 887 | 0.38% |
| `statement/TryStatement` | 726 | 0.31% |
| `expression/RegularExpressionLiteral` | 664 | 0.28% |
| `expression/BinaryExpression` | 252 | 0.11% |
| `statement/ForInStatement` | 124 | 0.05% |
| `expression/PostfixUnaryExpression` | 120 | 0.05% |
| `expression/FunctionExpression` | 94 | 0.04% |
| `expression/TaggedTemplateExpression` | 89 | 0.04% |
| `expression/JsxElement` | 85 | 0.04% |
| `expression/SpreadElement` | 73 | 0.03% |
| `expression/SuperKeyword` | 52 | 0.02% |
| `expansion-limit` | 46 | 0.02% |
| `statement/TypeAliasDeclaration` | 45 | 0.02% |
| `expression/JsxSelfClosingElement` | 23 | 0.01% |
| `expression/ClassExpression` | 15 | 0.01% |
| `statement/InterfaceDeclaration` | 10 | 0.00% |
| `helper` | 8 | 0.00% |
| `expression/DeleteExpression` | 7 | 0.00% |
| `expression/PrefixUnaryExpression` | 4 | 0.00% |
| `generic-or-reserved` | 4 | 0.00% |
| `statement/LabeledStatement` | 2 | 0.00% |
| `expression/MetaProperty` | 2 | 0.00% |
| `expression/ExpressionWithTypeArguments` | 1 | 0.00% |
| `statement/LastStatement` | 1 | 0.00% |

## Feature incidence

Counts overlap. A body can contain several features and a syntactic occurrence may be unreachable. The last column measures how many bodies containing the feature translated. It cannot establish full support for that feature.

| Syntax category | Bodies containing it | Candidates | Candidate share |
| --- | ---: | ---: | ---: |
| `property` | 209,607 | 508 | 0.24% |
| `call` | 193,153 | 467 | 0.24% |
| `this` | 114,933 | 0 | 0.00% |
| `nested` | 102,706 | 3,728 | 3.63% |
| `arrow` | 97,613 | 4,076 | 4.18% |
| `branch` | 94,642 | 548 | 0.58% |
| `string` | 94,037 | 2,581 | 2.74% |
| `direct-call` | 81,596 | 38 | 0.05% |
| `method` | 80,520 | 1,958 | 2.43% |
| `assignment` | 52,496 | 58 | 0.11% |
| `object` | 49,019 | 673 | 1.37% |
| `nested-function` | 46,184 | 0 | 0.00% |
| `union` | 37,220 | 614 | 1.65% |
| `array` | 37,177 | 359 | 0.97% |
| `nullish` | 35,465 | 35 | 0.10% |
| `new` | 27,055 | 95 | 0.35% |
| `async` | 22,820 | 0 | 0.00% |
| `index` | 19,196 | 21 | 0.11% |
| `loop` | 18,701 | 32 | 0.17% |
| `template` | 16,641 | 270 | 1.62% |
| `type-erasure` | 15,845 | 129 | 0.81% |
| `spread` | 13,539 | 0 | 0.00% |
| `destructuring` | 12,906 | 0 | 0.00% |
| `class-constructor` | 12,106 | 0 | 0.00% |
| `optional` | 11,364 | 78 | 0.69% |
| `accessor` | 9,339 | 364 | 3.90% |
| `throw` | 8,920 | 97 | 1.09% |
| `try` | 8,398 | 0 | 0.00% |
| `typeof` | 7,718 | 596 | 7.72% |
| `default` | 5,585 | 27 | 0.48% |
| `break-continue` | 5,372 | 5 | 0.09% |
| `decorator` | 4,590 | 0 | 0.00% |
| `generic` | 4,565 | 114 | 2.50% |
| `instanceof` | 4,240 | 1 | 0.02% |
| `switch` | 3,293 | 98 | 2.98% |
| `bitwise` | 3,247 | 40 | 1.23% |
| `regexp` | 2,998 | 0 | 0.00% |
| `rest` | 1,761 | 0 | 0.00% |
| `tuple` | 1,051 | 16 | 1.52% |
| `JSX` | 430 | 0 | 0.00% |
| `generator` | 180 | 0 | 0.00% |
| `bigint` | 74 | 6 | 8.11% |
| `using` | 11 | 0 | 0.00% |
