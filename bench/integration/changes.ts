// One intentional edit for each paired application run. All changes are
// local to the test copies. The baseline contracts predate these edits.
import assert from "node:assert/strict";
import type { Case } from "../corpus/cases.ts";
import { selected } from "../corpus/selected.ts";

export const changes = [
  {
    id: "three/lerp",
    from: "( 1 - t ) * x + t * y",
    to: "x + ( y - x ) * t",
    args: ["1e308", "-1e308", "0"],
    before: "1e308",
    after: "NaN",
  },
  {
    id: "reselect/referenceEqualityCheck",
    from: "(a, b) => a === b",
    to: "(a, b) => Object.is(a, b)",
    args: ["NaN", "NaN"],
    before: "false",
    after: "true",
  },
  {
    id: "ky/isObject",
    from: "value !== null && typeof value === 'object'",
    to: "typeof value === 'object'",
    args: ["null"],
    before: "false",
    after: "true",
  },
  {
    id: "radashi/inRange",
    from: "number < Math.max(start, end)",
    to: "number <= Math.max(start, end)",
    args: ["1", "0", "1"],
    before: "false",
    after: "true",
  },
  {
    id: "is/isFiniteNumber",
    from: "return Number.isFinite(value);",
    to: "return typeof value === 'number';",
    args: ["NaN"],
    before: "false",
    after: "true",
  },
  {
    id: "toolkit/isLength",
    from: "Number.isSafeInteger(value)",
    to: "Number.isInteger(value)",
    args: ["9007199254740992"],
    before: "false",
    after: "true",
    // The old conditions say nothing about the upper bound. This new
    // specification was written AFTER seeing an upstream test failure.
    followup: "!result || Number.isSafeInteger(value)",
  },
  {
    id: "redux/emptyComposition",
    from: "<T>(arg: T) => arg",
    to: "<T>(arg: T) => arg ?? undefined",
    args: ["null"],
    before: "null",
    after: "undefined",
  },
];
export type Change = (typeof changes)[number];

export function target(change: Change) {
  const cases = selected([change.id]);
  assert.equal(cases.length, 1);
  return cases[0];
}
export function updated(c: Case, change: Change) {
  if (!c.arrow) return c;
  assert.equal(c.arrow, change.from);
  return { ...c, arrow: change.to };
}
export function substitute(source: string, change: Change) {
  assert.equal(source.split(change.from).length, 2, change.id + " needs one unique substitution");
  assert.notEqual(change.from, change.to);
  return source.replace(change.from, change.to);
}
