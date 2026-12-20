// This file intentionally fails. Both inputs are finite and ordered.
/**
 * @requires first === 0.2 && end === 0.9
 * @ensures first + result === end
 */
export function interval(first: number, end: number): number {
  return end - first;
}
