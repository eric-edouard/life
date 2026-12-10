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
