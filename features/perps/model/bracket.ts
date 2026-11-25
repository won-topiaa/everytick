/**
 * The exits a chart-picked limit order starts with: the stop one step from the entry and the target two steps the
 * other way, so the order risks one to make two. The step is a distance in price the chart hands over with the
 * pick (a twelfth of what is in view), so all three lines land on screen and can be dragged from there.
 * Returns [target, stop]; [0, 0] when there is no step, or a price would not be positive or would round onto the entry.
 */
export function bracket(entry: number, long: boolean, step: number, dp: number): [number, number] {
  if (!(entry > 0) || !(step > 0)) return [0, 0];
  const r = (v: number) => Number(v.toFixed(Math.max(0, Math.min(12, dp))));
  const target = r(long ? entry + 2 * step : entry - 2 * step), stop = r(long ? entry - step : entry + step);
  return target > 0 && stop > 0 && target !== r(entry) && stop !== r(entry) ? [target, stop] : [0, 0];
}
