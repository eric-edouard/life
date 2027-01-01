import { join } from "node:path";

import { keptReader } from "../../core/file-read-cache";
import { filesIn } from "../../core/files";
import { rowsOf } from "../../core/jsonl";
import { Unit } from "../../records/unit";
import type { Deletions } from "../corrections/deletions";
import { isGone } from "../corrections/deletions";
import { UNITS } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { voiceUnitId } from "../units/unit-ids";
import { isFrozen } from "../units/units";

// Which recorded turns are in a voice unit he deleted: the voice server keeps them, and a deletion names the unit alone.

/** A recorded turn as far as its unit goes: when, and in which recorded conversation. */
interface PlacedTurn {
  at: string;
  conversation: string;
}

/** The deleted unit a turn is in, if any: its conversation-day, or a chapter (`isFrozen`) of its conversation around it. */
export type DeletedUnitOf = (turn: PlacedTurn) => string | undefined;

const MINUTE_BUCKET_LEN = 16;

const cachedMapGet = (
  map: Map<string, string>,
  key: string,
  make: () => string
): string => {
  const existing = map.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const next = make();
  map.set(key, next);
  return next;
};

const makeUnitLookup = (): ((t: PlacedTurn) => string) => {
  const minuteDay = new Map<string, string>();
  const convUnit = new Map<string, string>();
  return (t: PlacedTurn): string => {
    const day = cachedMapGet(minuteDay, t.at.slice(0, MINUTE_BUCKET_LEN), () =>
      localDate(t.at)
    );
    return cachedMapGet(convUnit, `${t.conversation}\0${day}`, () =>
      voiceUnitId(t.conversation, day)
    );
  };
};

const ChapterRow = Unit.pick({
  end: true,
  id: true,
  key: true,
  source: true,
  start: true,
  summary: true,
}).strip();
// ponytail: every day file is read once per process, and only when some unit is deleted; `readLiveUnits` keeps them alike.
const DAY_FILES_CAP = 16_384;
const chaptersIn = keptReader(
  (path) =>
    rowsOf(path, ChapterRow)
      .filter(isFrozen)
      .map((u) => ({
        conversation: u.key,
        from: Date.parse(u.start),
        id: u.id,
        to: Date.parse(u.end),
      })),
  DAY_FILES_CAP
);

/**
 * `DeletedUnitOf` under `d`. A chapter's id names no conversation, so its stored row does (kept once deleted, `writeUnits`),
 * read from the day files: the index can be a write behind them.
 */
export const readDeletedUnitOf = async (
  d: Deletions
): Promise<DeletedUnitOf> => {
  if (![...d.refs].some((r) => r.startsWith("unit_"))) {
    return () => undefined;
  }
  const chapters = Map.groupBy(
    (await filesIn(UNITS))
      .flatMap((n) => chaptersIn(join(UNITS, n)))
      .filter((c) => isGone(c.id, d)),
    (c) => c.conversation
  );
  const unitOf = makeUnitLookup();
  return (t) => {
    const day = unitOf(t);
    if (isGone(day, d)) {
      return day;
    }
    const own = chapters.get(t.conversation);
    if (own === undefined) {
      return undefined;
    }
    const at = Date.parse(t.at);
    return own.find((c) => c.from <= at && at <= c.to)?.id;
  };
};
