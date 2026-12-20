// Raise one candidate in the proof witness search. Saturate at the largest
// safe integer. The caller checks every strict edge again before using it.
/**
 * @requires index53(current) && index53(lower) && index53(gap) && gap <= 1
 * @ensures current <= result
 * @ensures lower <= result
 * @ensures !(lower < current) || result === current
 * @ensures !(0 < gap) || (!(lower < 9007199254740991) || lower < result)
 */
export function raiseWitness(current: number, lower: number, gap: number): number {
  if (lower >= 9007199254740991) return lower;
  return Math.max(current, lower + gap);
}
