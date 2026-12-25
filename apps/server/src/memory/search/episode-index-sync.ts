import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import { EMBEDDER_MODEL, textHashOf } from "../../core/embedder";
import { openWritable } from "../../core/sqlite";
import type { Correction } from "../../records/correction";
import { Episode } from "../../records/episode";
import { syncAnsweredChecksInDb } from "../index/answered-checks";
import { episodesInDayOrder } from "../index/memory-reads";
import {
  MEMORY_STORE_VERSION,
  syncCorrectionRefsInDb,
  syncEpisodesInDb,
} from "../index/memory-store";
import {
  CORRECTIONS,
  EPISODES,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  INDEX,
} from "../store/memory-paths";
import {
  IN,
  idsOf,
  isBusy,
  isFileSyncNeeded,
  isFolderSyncNeeded,
  readProjectionStamp,
  readUserVersion,
  writeProjectionStamp,
} from "../store/projection";
import { daysOf } from "../time/zone-time";
import { episodeTextNow } from "./index-rows";

/** Where each standing episode lives (`episode_days`) and who it is with as of today (`episode_people`). */
export interface EpisodeRows {
  days: { day: string; episode: string }[];
  people: { episode: string; person: string }[];
}

/** `insert or ignore` into `db`'s `table` of `n` columns. */
const insertInto = (db: Database, table: string, n: number) =>
  db.prepare(
    `insert or ignore into ${table} values (${Array.from({ length: n }, () => "?").join(", ")})`
  );

export function indexEpisodes(
  db: Database,
  episodes: readonly Episode[],
  episodeRows: EpisodeRows
) {
  const episodeDay = insertInto(db, "episode_days", 2);
  for (const { day, episode } of episodeRows.days) {
    episodeDay.run(episode, day);
  }
  const episodePerson = insertInto(db, "episode_people", 2);
  for (const { episode, person } of episodeRows.people) {
    episodePerson.run(episode, person);
  }
  const hash = insertInto(db, "search_hashes", 2);
  const textRow = insertInto(db, "searched_texts", 3);
  for (const episode of episodes) {
    const words = episodeTextNow(episode);
    hash.run(episode.id, textHashOf(EMBEDDER_MODEL, words));
    textRow.run(episode.id, daysOf(episode)[0], words);
  }
}

const episodeRowsOf = (
  episodes: readonly Episode[],
  files: readonly { day: string; id: string }[],
  refOf: (ref: string) => string
): EpisodeRows => {
  const dayFiles = Map.groupBy(files, (x) => x.id);
  return {
    days: episodes.flatMap((m) =>
      [...new Set(dayFiles.get(m.id)?.map((x) => x.day))].map((day) => ({
        day,
        episode: m.id,
      }))
    ),
    people: episodes.flatMap((m) =>
      [...new Set(m.people.map((p) => refOf(p.ref)))].map((person) => ({
        episode: m.id,
        person,
      }))
    ),
  };
};

/** Deletes `ids`' rows from each `[table, column]` of `where`, in the caller's transaction. */
export function deleteRows(
  db: Database,
  ids: readonly string[],
  where: readonly (readonly [string, string])[]
) {
  for (const [table, col] of where) {
    db.run(`delete from ${table} where ${col} ${IN}`, [JSON.stringify(ids)]);
  }
}

/** Episodes `ids` as they stand now (`episodesNow` over their lines): their days, text and hash, and with `refOf` who
 * each is with today, written in the caller's transaction after their old rows go. Search's catch-up passes no `refOf`. */
export function projectEpisodes(
  db: Database,
  ids: readonly string[],
  corrections: Correction[],
  refOf?: (ref: string) => string
) {
  deleteRows(db, ids, [
    ["episode_days", "episode"],
    ["searched_texts", "id"],
    ["search_hashes", "id"],
    ...(refOf ? [["episode_people", "episode"] as const] : []),
  ]);
  const rows = db
    .query<{ day: string; id: string; raw_json: string }, [string]>(
      `select day, id, raw_json from episode_lines where id ${IN} order by day, line_no`
    )
    .all(JSON.stringify(ids));
  const standing = episodesInDayOrder(
    rows.map((r) => Episode.parse(JSON.parse(r.raw_json))),
    corrections
  );
  const epRows = episodeRowsOf(standing, rows, refOf ?? ((r) => r));
  indexEpisodes(db, standing, refOf ? epRows : { ...epRows, people: [] });
}

const SEARCHED_EPISODES_DIRTY_STAMP = "searched_episodes_dirty";

const maxEpisodeDirtySeq = (db: Database): number =>
  db
    .query<{ n: number }, []>(
      "select coalesce(max(seq), 0) as n from index_dirty where kind in ('episode', 'ref')"
    )
    .get()?.n ?? 0;

const syncSearchedEpisodesInDb = (
  db: Database,
  corrections: Correction[]
): void => {
  if (readUserVersion(db) !== MEMORY_STORE_VERSION) {
    return;
  }
  db.transaction(() => {
    syncEpisodesInDb(db);
    syncCorrectionRefsInDb(db);
    syncAnsweredChecksInDb(db);
    const maxSeq = maxEpisodeDirtySeq(db);
    const lastSynced = Number(
      readProjectionStamp(db, SEARCHED_EPISODES_DIRTY_STAMP) ?? "0"
    );
    if (maxSeq === 0 || maxSeq <= lastSynced) {
      return;
    }
    const refs = idsOf(
      db,
      "select id from index_dirty where kind in ('episode', 'ref') and seq > ?",
      lastSynced
    );
    if (refs.length === 0) {
      writeProjectionStamp(db, SEARCHED_EPISODES_DIRTY_STAMP, String(maxSeq));
      return;
    }
    const json = JSON.stringify([...new Set(refs)]);
    const episodes = idsOf(
      db,
      "select distinct id from episode_lines where id in (select value from json_each(?1)) union select episode from episode_units where unit in (select value from json_each(?1))",
      json
    );
    projectEpisodes(db, episodes, corrections);
    writeProjectionStamp(db, SEARCHED_EPISODES_DIRTY_STAMP, String(maxSeq));
  }).immediate();
};

/**
 * Before an unranged episode search (finding 10): brings `searched_texts` and `episode_days` up to the episode files and
 * his corrections and answers, and nothing else: no `reindex()` (search holds no memory lock; a rebuild, an add-on
 * toggle or a directory change stays the locked writer's). The episodes stay in `index_dirty` for the next `reindex`.
 * Waits at most `busyMs` for another writer, then leaves the last indexed text (one locked write behind at most).
 */
const needsSearchedEpisodeSync = (path: string): boolean => {
  let ro: Database | undefined;
  try {
    ro = new Database(path, { readonly: true });
    if (readUserVersion(ro) !== MEMORY_STORE_VERSION) {
      return false;
    }
    if (
      isFolderSyncNeeded(ro, EPISODES) ||
      isFileSyncNeeded(ro, CORRECTIONS) ||
      isFileSyncNeeded(ro, FACT_CHECK_ANSWERS) ||
      isFileSyncNeeded(ro, FACT_CHECKS)
    ) {
      return true;
    }
    const maxSeq = maxEpisodeDirtySeq(ro);
    const lastSynced = Number(
      readProjectionStamp(ro, SEARCHED_EPISODES_DIRTY_STAMP) ?? "0"
    );
    return maxSeq > lastSynced;
  } catch {
    return true;
  } finally {
    ro?.close();
  }
};

export function syncSearchedEpisodes(
  corrections: Correction[],
  path = INDEX,
  busyMs = 2000
) {
  if (!(existsSync(path) && needsSearchedEpisodeSync(path))) {
    return;
  }
  let db: Database | undefined;
  try {
    db = openWritable(path, busyMs);
    syncSearchedEpisodesInDb(db, corrections);
  } catch (error) {
    if (!isBusy(error)) {
      throw error;
    }
  } finally {
    db?.close();
  }
}
