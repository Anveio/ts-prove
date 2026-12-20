/** @requires u32(value) && u32(limit)
 * @ensures result <= limit
 * @ensures !(value <= limit) || result === value
 */
export var cap = function (value: number, limit: number): number {
  var clamped = value < limit ? value : limit;
  return clamped;
};
