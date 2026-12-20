# TypeScript proof support

Run `bun run features` to reproduce these 113 probes. The [source and predicates](../bench/features.ts) specify the exact scope. A row covers its example within the [model assumptions](../AGENTS.md), not every use of a language feature.

For each of 73 accepted examples the checker proves the stated property on a nonempty domain and finds a counterexample to its logical negation. Another 10 examples must fail a specific proof obligation and 30 must be rejected for a specific translation error. A crash, timeout or missing model cannot count as a successful test.

AnTT rows check the unsigned lowering here. The [native workflow](../.github/workflows/verdict.yml) separately builds the two production translation suites on Linux. JS and TSX probes cover selected bodies in those files. They do not verify application builds or rendering.

## Declarations and type syntax

| Probe | Required outcome |
| --- | --- |
| Historical bool with explicit opt-in | Z3 |
| Module and exported function | Z3 |
| Anonymous default export | Z3 |
| Generic identity | Z3 |
| Constrained generic arrow | Z3 |
| Literal union through an alias | Z3 |
| Opaque mapped and conditional types | Z3 |
| Overload implementation | Z3 |
| Type assertions and satisfies are erased | Z3 |
| TypeScript inside TSX | Z3 |
| ES module syntax | Z3 |
| CommonJS source | Z3 |
| JavaScript with JSDoc | Z3 |
| Optional JSDoc parameter with a runtime fallback | Z3 |
| Closed arrow in a call | Z3 |
| Ordinary function expression | Z3 |
| Static class method | Z3 |
| Class field arrow | Z3 |
| Object method | Z3 |
| Explicit relative numeric import | Z3 |
| Immutable local function composition | Z3 |

## Primitive values and predicates

| Probe | Required outcome |
| --- | --- |
| Optional chaining and nullish coalescing | Z3 |
| Literal defaults preserve null | Z3 |
| Boolean short circuit and truthiness | Z3 |
| Nullish equality | Z3 |
| Type guard with typeof and Number.isFinite | Z3 |
| Array identity and null separation | Z3 |
| Signed zero and reciprocal | Z3 |
| NaN versus strict equality | Z3 |
| Subnormal underflow | Z3 |
| Rounding ties at a negative half | Z3 |
| Min and max signed-zero tie | Z3 |
| Signed number remainder | Z3 |
| Truncation, floor, ceiling and sign | Z3 |
| Integer and safe-integer guards | Z3 |
| Float32 rounding | Z3 |
| Bit shifts, complement and masking | Z3 |
| 32-bit multiplication and leading zeros | Z3 |
| BigInt division and remainder | Z3 |
| UTF-16 code units | Z3 |
| String index returns undefined out of range | Z3 |
| Negative relative string index | Z3 |
| Code units and lone surrogates | Z3 |
| Dynamic index truncation | Z3 |
| Negative slice endpoints | Z3 |
| Substring exchanges endpoints | Z3 |
| Template with string and boolean parts | Z3 |
| String concat with primitives | Z3 |
| Explicit Boolean conversion | Z3 |
| Explicit Number conversion of boolean | Z3 |
| Explicit string conversion of a literal | Z3 |
| String slice | Z3 |
| String prefix, suffix and search | Z3 |
| String concatenation with a length bound | Z3 |

## Control flow and ordinary data

| Probe | Required outcome |
| --- | --- |
| Parameter updates and entry values | Z3 |
| Guarded throw and early return | Z3 |
| Fallthrough returns undefined | Z3 |
| Switch, fallthrough and break | Z3 |
| For loop with continue | Z3 |
| While loop with early break | Z3 |
| Do loop | Z3 |
| Fixed tuples with destructuring | Z3 |
| Plain interface and optional field | Z3 |
| Record parameter renamed with default | Z3 |
| Dense array index with guard | Z3 |
| Rest parameters and for-of | Z3 |
| Getter and explicit receiver | Z3 |
| Symbolic dense reads agree | Z3 |
| Tuple selection | Z3 |
| Fresh records, arrays and aliases | Z3 |
| Fresh literal spread | Z3 |

## Unsigned Rattle translations

| Probe | Required outcome |
| --- | --- |
| Unsigned lower and upper bounds | Z3 and AnTT |
| Exact nonnegative subtraction | Z3 and AnTT |

## Obligations that must fail

| Probe | Required outcome |
| --- | --- |
| Empty caller domain | Fails domain check |
| Reachable throw | Fails returns check |
| BigInt zero divisor | Fails returns check |
| Unproved loop limit | Fails bound check |
| Unchecked symbolic array index | Fails access check |
| Out-of-bounds array read | Fails access check |
| Index guard justified only by its own read | Fails access check |
| Cast used as a runtime guarantee | Fails ensures check |
| Rounding cancellation | Fails ensures check |
| Documented JSDoc default without a runtime fallback | Fails ensures check |

## Unsupported or effectful syntax

| Probe | Required outcome |
| --- | --- |
| Async function | Rejected at translation |
| Generator | Rejected at translation |
| Async iteration | Rejected at translation |
| Dynamic invocation | Rejected at translation |
| Recursive const helper | Rejected at translation |
| Captured mutable state | Rejected at translation |
| DOM access | Rejected at translation |
| Network calls | Rejected at translation |
| Construction | Rejected at translation |
| Receiver mutation | Rejected at translation |
| Private slots | Rejected at translation |
| Decorated class | Rejected at translation |
| Nullish source of an empty object binding | Rejected at translation |
| Non-iterable source of an empty array binding | Rejected at translation |
| Resource disposal | Rejected at translation |
| Exception handler | Rejected at translation |
| For-in enumeration | Rejected at translation |
| Dynamic numeric interpolation | Rejected at translation |
| String conversion with possible object hooks | Rejected at translation |
| Unspecified field read | Rejected at translation |
| Unspecified array access | Rejected at translation |
| Sparse array literal | Rejected at translation |
| Dynamic object keys | Rejected at translation |
| Arbitrary loose equality | Rejected at translation |
| Implicit mixed-type addition | Rejected at translation |
| Unsupported math intrinsic | Rejected at translation |
| Regular expression call | Rejected at translation |
| JSX element | Rejected at translation |
| Side-effecting assignment in a return | Rejected at translation |
| Unknown import without a pinned source | Rejected at translation |
