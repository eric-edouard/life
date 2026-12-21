import { z } from "zod";

import { readLineCount, readLines } from "../../core/file-lines";
import { decode, encode } from "../store/page-cursor";

/** Each source's position: one past the last line (or row) the cursor covers. A line's position never changes. */
type Cursor = Record<string, number>;

/** A feed's cursor as a client sends it back (`encode`d); none starts at the beginning. */
export const parseCursor = (s: string | undefined): Cursor =>
  decode(s, z.record(z.string(), z.int().min(0)), {});

/**
 * A feed source: one past its last position (cheap: `readLineCount`, a store's last row) and its items from a position,
 * each at its own (a file's line numbers, a store's sparse rows), read only when the cursor is behind it.
 */
export interface Source<R> {
  end: number;
  name: string;
  rows: (from: number) => Iterable<[number, R]>;
}

/** A list as a feed source, each item at its index. */
export const listSource = <R>(name: string, list: R[]): Source<R> => ({
  end: list.length,
  name,
  rows: (from) => list.slice(from).map((r, i) => [from + i, r]),
});

/** An append-only file as a feed source, up to its end when made: a page holds one block of its lines at a time (`readLines`). */
export function fileSource(path: string, name: string): Source<string> {
  const end = readLineCount(path);
  return {
    end,
    name,
    *rows(from) {
      let n = from;
      for (const line of readLines(path, from, end)) {
        yield [n, line];
        n += 1;
      }
    },
  };
}

/** Where a source's page starts: its place in the cursor, never past its end. */
function pageStartOf(s: Source<unknown>, cursor: Cursor) {
  const from = cursor[s.name] ?? 0;
  if (s.end < from) {
    throw new Error(
      `cursor is past the end of ${s.name}: start again without a cursor`
    );
  }
  return from;
}

/**
 * One page of a feed: the items `item` makes of the rows past `cursor`, source by source in the given order, at most
 * `limit`. The new cursor covers exactly the rows scanned (a source read to its end, its end), so the next page starts
 * where this one stopped and rows written anywhere meanwhile are picked up, none twice. `remaining` counts the items past
 * the new cursor. A source not given keeps its place.
 */
export function feedPage<R, T>(
  sources: Source<R>[],
  cursor: Cursor,
  limit: number,
  item: (source: string, row: R, n: number) => T | null
) {
  const next: Cursor = { ...cursor };
  const items: T[] = [];
  let remaining = 0;
  for (const s of sources) {
    const from = pageStartOf(s, cursor);
    let taken = from;
    let full = false;
    for (const [n, row] of s.end > from ? s.rows(from) : []) {
      const it = item(s.name, row, n);
      full ||= items.length >= limit;
      if (full) {
        remaining += it !== null ? 1 : 0;
      } else {
        if (it !== null) {
          items.push(it);
        }
        taken = n + 1;
      }
    }
    next[s.name] = full ? taken : Math.max(taken, s.end);
  }
  return { cursor: encode(next), items, remaining };
}
