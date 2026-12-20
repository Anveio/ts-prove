# Adding contracts to an application

1. Work in a separate clone of ts-prove. Keep the app's TypeScript version, package manager, compiler options and lockfile. Pick a pure function with an independently useful specification.
2. Add only a JSDoc comment directly above a function, function-valued variable or static method. Preserve all existing logic. If the function already has JSDoc, insert the contract block above it so TypeScript keeps its parameter types. Use one `@requires` or `@ensures` per line. Parameters and `result` are in scope. Require at least one postcondition. Match the caller's actual domain, including zero, negatives and exceptional numbers.
3. Run `bun run check ../app/path.ts --json` and replay counterexamples in the app's tests. A failed claim can mean a bug, an invalid assumption or an overly strong requirement. Avoid changing a precondition solely to make a check pass.
4. Use `--expect N --expect-claims M` to catch deletions. Add a type-correct negative control. Keep normal application tests. Publish exact counts of bodies, domains, claims and failed or unsupported cases.
5. If exact integer migration is intended, use `u32(x)` or `index53(x)` explicitly for every number input. Run `bun run setup:antt` and `bun run check file.ts --require-rattle`. Use `--native` for a full Linux Rattle build. Keep emitted sources and the manifest available for review.

## Accepted subset

- Numeric and boolean arguments, plus `unknown` under a `typeof x === "number" && ...` guard. Parameters must have explicit types or numeric JS `@param` tags. Pass `--legacy-bool` only when `bool` is the historical TypeScript primitive.
- Arithmetic `+ - * /`, strict equality, ordering, boolean negation, short-circuit boolean operations, conditionals, initialized immutable locals and early returns. A throw on a path allowed by the preconditions fails verification.
- `Math.min/max` with two operands, `Math.trunc/floor/ceil/abs`, `Number.isFinite/isNaN/isInteger/isSafeInteger` and `Object.is` on numbers. Normal, unmodified built-ins and initialized modules are assumed.
- Direct named imports of numeric constants require explicit `--include path/to/constants.ts`. Only relative paths resolving to a supplied source are read. No app code is executed during proof checks.
- The native subset uses nonnegative safe integers, order tests, linear arithmetic, constant multiplication and nested min/max. Postconditions may use comparisons, conjunction and `!premise || consequence`. Every intermediate must stay in range. Integer equality collapses signed zero.
- Dynamic calls, loops, mutation, closures over application state, async functions, coercions and most object operations are unsupported. Do not use this as proof of the host compiler or its runtime. Unsupported syntax fails the check.

## Extending this tool

Read `src/parse.ts`, `src/ir.ts`, `src/smt.ts` and `src/natural.ts` together. Define the JavaScript semantics and supported input types before introducing an operation. Add a positive check, a falsifiable property, boundary cases and rejection tests. Always derive both backends from the same parsed body. Avoid string substitution of user-controlled expressions in checker source.

Run `bun run verify`. Regenerate `bench/generated.rt` with `bun bench/native.ts --record` after reviewing translation changes. Recheck source hashes and the paired native mutation in CI. Re-run `bun run compat` for changes to contract placement or legacy syntax. Preserve the distinction between generated artifacts, solver results, AnTT and native Rattle.
