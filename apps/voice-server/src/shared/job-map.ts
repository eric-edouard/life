import type { JobMap } from "@voice/db/schema";

export function captureRange({ segments }: JobMap) {
  if (segments.length === 0) {
    return null;
  }
  return {
    end: Math.max(...segments.map(([, to]) => to)),
    start: Math.min(...segments.map(([from]) => from)),
  };
}

// Where each kept interval begins in the prepared audio (ms): the map's `starts` when its audio was
// joined from fragments (audio.ts `joinOggOpus`), else each one separator after the one before.
export function startsOf({ segments, separatorMs, starts }: JobMap) {
  if (starts) {
    return starts;
  }
  let next = 0;
  return segments.map(([start, end]) => {
    const at = next;
    next += end - start + separatorMs;
    return at;
  });
}

// Capture instant (epoch ms) of a prepared-audio position. A position before an interval's start
// (in a separator) moves forward to it, as the client's TimeMap rounds turn starts. Cases both
// read: fixtures/time-map.json.
export function captureMillis(map: JobMap, preparedSeconds: number) {
  const position = Math.round(preparedSeconds * 1000);
  const starts = startsOf(map);
  const i = map.segments.findIndex(
    ([from, to], k) => position < (starts[k] ?? 0) + to - from
  );
  const [start = 0] = map.segments[i] ?? [];
  return i === -1
    ? null
    : Math.round(start + Math.max(0, position - (starts[i] ?? 0)));
}

// Capture instant (epoch ms) of a prepared-audio end position. A boundary or separator position snaps
// back to the preceding interval's end instead of jumping forward across cut-out silence.
export function captureEndMillis(map: JobMap, preparedSeconds: number) {
  if (map.segments.length === 0) {
    return null;
  }
  const position = Math.round(preparedSeconds * 1000);
  const starts = startsOf(map);
  if (position < (starts[0] ?? 0)) {
    return null;
  }
  let i = 0;
  for (let k = 1; k < map.segments.length; k += 1) {
    if ((starts[k] ?? 0) < position) {
      i = k;
    }
  }
  const [from = 0, to = 0] = map.segments[i] ?? [];
  return Math.min(to, Math.round(from + position - (starts[i] ?? 0)));
}

// The kept interval holding capture instant `at` (epoch ms): where it ends, and where `at` plays in
// the prepared audio (ms), `captureMillis` the other way. Null outside the kept intervals.
export function keptAt(map: JobMap, at: number) {
  const i = map.segments.findIndex(([from, to]) => from <= at && at < to);
  const [start = 0, end = 0] = map.segments[i] ?? [];
  return i === -1
    ? null
    : { end, prepared: (startsOf(map)[i] ?? 0) + at - start };
}
