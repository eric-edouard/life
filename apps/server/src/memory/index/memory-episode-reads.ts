import type { Database } from "bun:sqlite";

import { daysBefore } from "../../core/clock";
import type { Correction } from "../../records/correction";
import type { Episode } from "../../records/episode";
import { episodesNow, hiddenIdsOf } from "../corrections/status-folds";
import { OWNER } from "../identity/read-truth";
import { EPISODES, INDEX } from "../store/memory-paths";
import { IN, idsOf, isFolderSyncNeeded, rawRowsOf } from "../store/projection";
import { daysOf, inDays } from "../time/zone-time";
import type { HandleFrom } from "../units/units";
import {
  syncEpisodesInDb,
  withMemoryStore,
  withMemoryStoreRead,
} from "./memory-store";

export const isEpisodesDirty = (db: Database) =>
  isFolderSyncNeeded(db, EPISODES);

/** Episodes as they stand (`episodesNow`), by their first day. */
export const episodesInDayOrder = (
  lines: Episode[],
  corrections: Correction[],
  opts?: { includeStale?: boolean }
) =>
  episodesNow(lines, corrections, opts).toSorted((a, b) =>
    daysOf(a)[0].localeCompare(daysOf(b)[0])
  );

/** Loads every `episode_lines` row for `ids` (id-closure) in `(day, line_no)` order. */
export function episodeLinesForIds(
  db: Database,
  ids: readonly string[]
): Episode[] {
  if (ids.length === 0) {
    return [];
  }
  return rawRowsOf<Episode>(
    db,
    `select raw_json from episode_lines where id ${IN} order by day, line_no`,
    JSON.stringify([...new Set(ids)])
  );
}

/** Single raw episode line by required `id` (even if hidden by a correction, for `deletion-targets.ts`). */
export function readEpisodeLineById(
  id: string,
  indexPath = INDEX
): Episode | undefined {
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    return rawRowsOf<Episode>(
      db,
      "select raw_json from episode_lines where id = ? order by day, line_no limit 1",
      id
    )[0];
  }, indexPath);
}

/** Episodes as they stand now overlapping calendar day range `[range.from, range.to]` (required), with full id-closure; falls back to last synced rows on a busy index (`withMemoryStoreRead`). */
export function readEpisodesOverlapping(
  range: { from: string; to: string },
  corrections: Correction[],
  indexPath = INDEX,
  busyMs = 10_000
): Episode[] {
  return withMemoryStoreRead(
    (db) => {
      const ids = idsOf(
        db,
        "select id from episode_lines where end_day >= ? and start_day <= ?",
        range.from,
        range.to
      );
      // A line overlaps; the episode's latest version may have moved out of the range.
      return episodesInDayOrder(
        episodeLinesForIds(db, ids),
        corrections
      ).filter(inDays(range));
    },
    {
      busyMs,
      isSyncNeeded: isEpisodesDirty,
      path: indexPath,
      sync: syncEpisodesInDb,
    }
  );
}

/** Raw episode lines for `episodes.ts` (days in `[from, to]` plus any `extraIds` referenced by `wrong` corrections), id-closed. */
export function readEpisodeLinesForWindow(
  query: { extraIds?: readonly string[]; from: string; to: string },
  indexPath = INDEX
): Episode[] {
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    return episodeLinesForIds(db, [
      ...idsOf(
        db,
        "select id from episode_lines where end_day >= ? and start_day <= ?",
        query.from,
        query.to
      ),
      ...idsOf(
        db,
        "select distinct id from episode_lines where day >= ? and day <= ?",
        query.from,
        query.to
      ),
      ...(query.extraIds ?? []),
    ]);
  }, indexPath);
}

/** Raw episode lines touching any unit in `unitIds` plus `extraIds` (for `extract.ts`), id-closed. */
export function readEpisodeLinesForUnits(
  query: { extraIds?: readonly string[]; unitIds: readonly string[] },
  indexPath = INDEX
): Episode[] {
  if (query.unitIds.length === 0 && (query.extraIds?.length ?? 0) === 0) {
    return [];
  }
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    const byUnit = idsOf(
      db,
      `select distinct episode as id from episode_units where unit ${IN}`,
      JSON.stringify(query.unitIds)
    );
    return episodeLinesForIds(db, [...byUnit, ...(query.extraIds ?? [])]);
  }, indexPath);
}

/** Episodes touching `unitIds` plus `extraIds` (for `doubts.ts` `memoryLinesNow` over specific units). */
export function readEpisodesForUnits(
  query: { extraIds?: readonly string[]; unitIds: readonly string[] },
  corrections: Correction[],
  indexPath = INDEX
): Episode[] {
  return episodesInDayOrder(
    readEpisodeLinesForUnits(query, indexPath),
    corrections
  );
}

function collectOwnerEpisodeIds(
  db: Database,
  excluded: ReadonlySet<string>,
  windowDays: number,
  minImportance: number,
  ids: Set<string>
) {
  const ownerRows = db
    .query<{ end_day: string; id: string }, [number]>(
      "select id, end_day from episode_lines where importance >= ? order by end_day desc"
    )
    .all(minImportance);
  const maxOwnerDay = ownerRows.find((r) => !excluded.has(r.id))?.end_day;
  if (maxOwnerDay === undefined || maxOwnerDay === "") {
    return;
  }
  const since = daysBefore(maxOwnerDay, windowDays);
  for (const id of idsOf(
    db,
    "select distinct id from episode_lines where end_day >= ? and importance >= ?",
    since,
    minImportance
  )) {
    ids.add(id);
  }
}

/** For each person/org ref in `subjects` (including `OWNER`), finds their newest surviving episode day (`>= minImportance`) and returns their `windowDays` window (for `situations.ts`). */
export function readRecentEpisodesForPeople(
  subjects: readonly string[],
  windowDays: number,
  people: {
    corrections: Correction[];
    refOf: (ref: string, from?: HandleFrom, inConversation?: string) => string;
  },
  minImportance = 0,
  indexPath = INDEX,
  opts?: { includeStale?: boolean }
): Episode[] {
  if (subjects.length === 0) {
    return [];
  }
  const wanted = new Set(subjects);
  const excluded = hiddenIdsOf(people.corrections);
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    const ids = new Set<string>();
    if (wanted.has(OWNER)) {
      collectOwnerEpisodeIds(db, excluded, windowDays, minImportance, ids);
    }
    const rawRefs = db
      .query<{ person: string }, [number]>(
        "select distinct person from episode_people_raw where importance >= ?"
      )
      .all(minImportance);
    const byCanon = new Map<string, string[]>();
    const keptRefs = rawRefs
      .map((r) => ({ canon: people.refOf(r.person), person: r.person }))
      .filter(({ canon }) => wanted.has(canon) && canon !== OWNER);
    for (const { canon, person } of keptRefs) {
      const list = byCanon.get(canon) ?? [];
      list.push(person);
      byCanon.set(canon, list);
    }
    const newestFor = db.query<
      { day: string; episode: string },
      [string, number]
    >(
      "select episode, day from episode_people_raw where person in (select value from json_each(?)) and importance >= ? order by day desc"
    );
    const windowFor = db.query<{ episode: string }, [string, number, string]>(
      "select episode from episode_people_raw where person in (select value from json_each(?)) and importance >= ? and day >= ?"
    );
    const windows = [...byCanon.values()]
      .map((raws) => {
        const json = JSON.stringify(raws);
        const latest = newestFor
          .all(json, minImportance)
          .find((r) => !excluded.has(r.episode));
        return latest ? { json, latest } : undefined;
      })
      .filter((w): w is NonNullable<typeof w> => w !== undefined);
    for (const { json, latest } of windows) {
      const since = daysBefore(latest.day, windowDays);
      for (const r of windowFor.all(json, minImportance, since)) {
        ids.add(r.episode);
      }
    }
    return episodesInDayOrder(
      episodeLinesForIds(db, [...ids]),
      people.corrections,
      opts
    );
  }, indexPath);
}
