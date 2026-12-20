/**
 * @requires Number.isFinite(value) && Number.isFinite(limit) && limit >= 0
 * @ensures result >= 0
 * @ensures result <= limit
 * @ensures !(value < 0) || result === 0
 */
export function bound(value: number, limit: number): number {
  if (value < 0) return 0;
  return Math.min(value, limit);
}
