import type { Database } from "bun:sqlite";

import { hiddenSourcesNow } from "../corrections/hidden-sources";
import { INDEX, UNITS } from "../store/memory-paths";
import { IN, isFolderSyncNeeded } from "../store/projection";
import { syncUnitsInDb, withMemoryStoreRead } from "./memory-store";

// Memory's read doors leaving out the sources he hid (`memory.hiddenSources`, `isSourceHidden`): episodes carry no
// source, so theirs is their units' (`unit_lines.source`). Read doors only; a writer or a builder's digest never calls
// these (`.claude/rules/memory.md`, "Hidden sources").

const isUnitsDirty = (db: Database) => isFolderSyncNeeded(db, UNITS);

/** Of `ids`, the units read from a hidden source; empty, and no read, while nothing is hidden. */
export function readHiddenUnitIds(
  ids: Iterable<string>,
  hidden: readonly string[] = hiddenSourcesNow(),
  indexPath = INDEX
): ReadonlySet<string> {
  const unique = [...new Set(ids)];
  if (hidden.length === 0 || unique.length === 0) {
    return new Set();
  }
  return withMemoryStoreRead(
    (db) =>
      new Set(
        db
          .query<{ id: string }, [string, string]>(
            `select id from unit_lines where id ${IN} and source in (select value from json_each(?))`
          )
          .all(JSON.stringify(unique), JSON.stringify(hidden))
          .map((r) => r.id)
      ),
    {
      busyMs: 10_000,
      isSyncNeeded: isUnitsDirty,
      path: indexPath,
      sync: syncUnitsInDb,
    }
  );
}

/** `episodes` without those resting on a hidden source: one hidden unit hides the episode whole. */
export function withoutHiddenEpisodes<E extends { units: readonly string[] }>(
  episodes: readonly E[],
  hidden: readonly string[] = hiddenSourcesNow(),
  indexPath = INDEX
): E[] {
  const gone = readHiddenUnitIds(
    episodes.flatMap((e) => e.units),
    hidden,
    indexPath
  );
  return gone.size === 0
    ? [...episodes]
    : episodes.filter((e) => !e.units.some((u) => gone.has(u)));
}

/** What a search over the index leaves out now: the ids of the units, observations and episodes read from a hidden source. */
export interface HiddenIds {
  episodes: ReadonlySet<string>;
  observations: ReadonlySet<string>;
  units: ReadonlySet<string>;
}

/** The hidden ids in the index `db` (`HiddenIds`); empty sets, and no query, while nothing is hidden. */
export function hiddenIdsIn(
  db: Database,
  hidden: readonly string[] = hiddenSourcesNow()
): HiddenIds {
  if (hidden.length === 0) {
    return { episodes: new Set(), observations: new Set(), units: new Set() };
  }
  const json = JSON.stringify(hidden);
  const ids = (sql: string) =>
    new Set(
      db
        .query<{ id: string }, [string]>(sql)
        .all(json)
        .map((r) => r.id)
    );
  // The projected `units` and the raw `unit_lines` both: either may lag the other until the next sync.
  const units = ids(
    "select id from units where source in (select value from json_each(?1)) union select id from unit_lines where source in (select value from json_each(?1))"
  );
  const episodes = new Set(
    db
      .query<{ id: string }, [string]>(
        "select distinct episode as id from episode_units where unit in (select value from json_each(?))"
      )
      .all(JSON.stringify([...units]))
      .map((r) => r.id)
  );
  return {
    episodes,
    observations: ids(
      "select id from observations where channel in (select value from json_each(?))"
    ),
    units,
  };
}

/** A section's candidates (`hashes` by meaning, `held` by words) without the ids in `gone`. */
export const withoutIds = <H extends { id: string }>(
  c: { hashes: readonly H[]; held: readonly string[] },
  gone: ReadonlySet<string>
) =>
  gone.size === 0
    ? { hashes: [...c.hashes], held: [...c.held] }
    : {
        hashes: c.hashes.filter((h) => !gone.has(h.id)),
        held: c.held.filter((id) => !gone.has(id)),
      };
