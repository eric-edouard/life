import { z } from "zod";

import { clock, isMeasuredCopy } from "../core/clock";
import type { SourceName } from "../core/source-name";
import { parseCursor } from "../memory/reads/changes";
import { decode, encode, MAX_PAGE } from "../memory/store/page-cursor";
import { deletedReadOf } from "../memory/units/sources";
import { isLifeOutput } from "../memory/units/units";
import type { SourceEvent } from "../records/source";
import type { Descriptor } from "../sources/shared/contract";

export interface ReplayKey {
  at: string;
  id: string;
}

/** Shared binary-order comparator for fallback replay sorting and keyset continuation. */
export function compareReplayKey(a: ReplayKey, b: ReplayKey): number {
  if (a.at !== b.at) {
    return a.at < b.at ? -1 : 1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? -1 : 1;
  }
  return 0;
}

const ReplayCursor = z.object({
  afterAt: z.string(),
  afterId: z.string(),
  realEnd: z.int().min(0),
});

export type ReplayCursor = z.infer<typeof ReplayCursor>;

const MessageCursor = z
  .object({
    __replay: z.record(z.string(), ReplayCursor).optional(),
  })
  .catchall(z.int().min(0));

/** Decodes an events cursor: per-source numeric positions plus any in-progress fallback replay keysets. */
export function parseMessageCursor(s: string | undefined): {
  positions: Record<string, number>;
  replay: Record<string, ReplayCursor>;
} {
  const { __replay: replay = {}, ...rest } = decode(s, MessageCursor, {});
  const positions: Record<string, number> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (typeof v === "number") {
      positions[k] = v;
    }
  }
  return { positions, replay };
}

interface ReplayableSource {
  incoming: NonNullable<Descriptor["incoming"]>;
  name: SourceName;
  read: (since: Date, before?: Date) => SourceEvent[];
}

/** Pages `s.incoming()` from `realEnd` to collect every live row id at `rowid >= realEnd` (each call caps at 501 rows). */
function collectLiveIds(
  s: ReplayableSource,
  realEnd: number,
  now: string
): { hasVisible: boolean; ids: Set<string> } {
  const ids = new Set<string>();
  let hasVisible = false;
  const measured = isMeasuredCopy();
  let nextFrom = realEnd;
  for (;;) {
    const { end, rows } = s.incoming(nextFrom);
    if (rows.length === 0) {
      break;
    }
    for (const r of rows) {
      if (r.row >= realEnd) {
        ids.add(r.id);
        if (!measured || r.at <= now) {
          hasVisible = true;
        }
      }
    }
    const lastRow = rows.at(-1)?.row;
    if (lastRow === undefined) {
      break;
    }
    const advanced = lastRow + 1;
    if (advanced <= nextFrom || advanced >= end) {
      break;
    }
    nextFrom = advanced;
  }
  return { hasVisible, ids };
}

export interface ReplayRead {
  hasLivePending: boolean;
  page: SourceEvent[];
  realEnd: number;
  total: number;
}

/**
 * Reads one page of fallback replay for `s`: strictly disjoint from live rows at `rowid >= realEnd` and resumed by
 * keyset `(afterAt, afterId)` under `compareReplayKey`.
 */
export function readReplayFeed(
  s: ReplayableSource,
  fallbackSince: string | undefined,
  activeReplay: ReplayCursor | undefined,
  realEnd: number,
  truncated: boolean
) {
  const afterAt =
    activeReplay !== undefined && activeReplay.afterAt.length > 0
      ? activeReplay.afterAt
      : undefined;
  const since = fallbackSince ?? afterAt;
  const now = clock().toISOString();
  const measured = isMeasuredCopy();
  const after = activeReplay
    ? { at: activeReplay.afterAt, id: activeReplay.afterId }
    : undefined;
  let replay: ReplayRead;
  if (since !== undefined && since.length > 0) {
    // Read replay candidates before snapshotting live ids at rowid >= realEnd so concurrent arrivals are excluded.
    const candidates = deletedReadOf(s.name, s.read)(new Date(since));
    const { hasVisible: hasLivePending, ids: liveIds } = collectLiveIds(
      s,
      realEnd,
      now
    );
    const replayed = candidates
      .filter(
        (e) =>
          !isLifeOutput(e) &&
          (!measured || e.at <= now) &&
          !liveIds.has(e.id) &&
          (!after || compareReplayKey(e, after) > 0)
      )
      .toSorted(compareReplayKey);
    replay = {
      hasLivePending,
      page: replayed.slice(0, MAX_PAGE),
      realEnd,
      total: replayed.length,
    };
  } else {
    replay = { hasLivePending: false, page: [], realEnd, total: 0 };
  }
  return {
    end: replay.page.length,
    from: 0,
    isCut: replay.total > replay.page.length,
    messages: replay.page.map((e, i) => [i, e] as [number, SourceEvent]),
    replay,
    truncated,
  };
}

/**
 * Reconciles `feedPage`'s numeric cursor with any in-progress fallback replay feeds: stores keysets under `__replay`
 * while paging and removes `__replay` once every replay finishes so normal cursors stay `Record<string, number>`.
 */
export function finishReplayCursor(
  pageCursor: string,
  prevReplay: Record<string, ReplayCursor>,
  replayFeeds: ReadonlyMap<string, ReplayRead>
): { cursor: string; hasMore: boolean } {
  const nextPositions = parseCursor(pageCursor);
  const nextReplay: Record<string, ReplayCursor> = { ...prevReplay };
  let hasMore = false;
  for (const [name, r] of replayFeeds) {
    const taken = nextPositions[name] ?? 0;
    nextPositions[name] = r.realEnd;
    if (taken < r.total) {
      const last = taken > 0 ? r.page[taken - 1] : undefined;
      nextReplay[name] = last
        ? { afterAt: last.at, afterId: last.id, realEnd: r.realEnd }
        : (prevReplay[name] ?? {
            afterAt: "",
            afterId: "",
            realEnd: r.realEnd,
          });
      hasMore = true;
    } else {
      Reflect.deleteProperty(nextReplay, name);
      hasMore ||= r.hasLivePending;
    }
  }
  const cursor = encode(
    Object.keys(nextReplay).length > 0
      ? { ...nextPositions, __replay: nextReplay }
      : nextPositions
  );
  return { cursor, hasMore };
}
