export type Interval = [number, number];
export function unioned(ranges: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [start, end] of ranges.toSorted((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (start >= end) {
      continue;
    }
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      out.push([start, end]);
    }
  }
  return out;
}
export function subtracting(ranges: Interval[], cut: Interval[]): Interval[] {
  return unioned(ranges).flatMap(([start, end]) => {
    const out: Interval[] = [];
    let cursor = start;
    for (const [from, to] of unioned(cut).filter(
      ([f, t]) => t > start && f < end
    )) {
      if (from > cursor) {
        out.push([cursor, from]);
      }
      cursor = Math.max(cursor, to);
    }
    return cursor < end ? [...out, [cursor, end] as Interval] : out;
  });
}
export const overlaps = (a: Interval, b: Interval) =>
  a[0] < b[1] && b[0] < a[1];
