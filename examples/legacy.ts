/**
 * @requires u32(first) && u32(end) && first < end
 * @ensures result > 0
 * @ensures first + result === end
 */
export function frameCount(first: number, end: number): number {
  return end - first;
}
