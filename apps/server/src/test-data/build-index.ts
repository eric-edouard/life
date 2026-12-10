import "./only-in-tests";
import type { ObservationStatusInputs } from "../memory/corrections/status-folds";
import {
  MEMORY_STORE_SCHEMA,
  MEMORY_STORE_VERSION,
  openMemoryStore,
} from "../memory/index/memory-store";
import type { HeldSummary } from "../memory/people/conversation-summaries";
import type {
  EpisodeRows,
  UnitWithVerdict,
} from "../memory/search/index-writer";
import {
  indexEpisodes,
  indexObservations,
  indexSummaries,
  indexUnits,
} from "../memory/search/index-writer";
import {
  recreateProjection,
  writeProjectionStamp,
} from "../memory/store/projection";
import type { Episode } from "../records/episode";
import type { Observation } from "../records/observation";

/**
 * Builds a standalone index at `path` from the rows given (tests and isolated builds): the store made again empty, then
 * every projected table (`observations`, `search`, `units`, `unit_search`, `episode_days`, `episode_people`,
 * `searched_texts`, `search_hashes`) written. `reindex` maintains the live one.
 */
export function buildIndex(
  observations: Observation[],
  path: string,
  statusInputs: ObservationStatusInputs,
  units: UnitWithVerdict[] = [],
  _builtAt?: Date,
  episodes: Episode[] = [],
  summaries: HeldSummary[] = [],
  episodeRows: EpisodeRows = { days: [], people: [] }
) {
  const unique = new Map(observations.map((o) => [o.id, o]));
  const { db } = openMemoryStore(path, 30_000);
  try {
    db.transaction(() => {
      recreateProjection(db, MEMORY_STORE_SCHEMA, MEMORY_STORE_VERSION);
      writeProjectionStamp(db, "db_id", crypto.randomUUID());
      indexEpisodes(db, episodes, episodeRows);
      indexSummaries(db, summaries);
      indexObservations(db, [...unique.values()], statusInputs);
      indexUnits(db, units);
    }).immediate();
    db.run("pragma wal_checkpoint(truncate)");
    return unique.size;
  } finally {
    db.close(true);
  }
}
