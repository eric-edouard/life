import { statSync } from "node:fs";
import { join } from "node:path";
import { filesIn } from "../core/files";
import {
  daysOf,
  EPISODES,
  episodesNow,
  episodesWhere,
  readCorrections,
  readEpisodeFiles,
  readIndex,
} from "./memory-files";

// A person's episodes, and one episode, read through the index (`episode_days`, `episode_people`, `index-writer.ts`):
// never every day of episodes.

/** Said when the index predates `episode_days`: it is rebuilt within the minute (`readStaleness`). */
const REBUILDING =
  "Life is rebuilding its index of who each episode is with: read again in a minute.";

/**
 * The episodes with `ref` as they stand, oldest first, a bounded read: the index names their episodes and the day
 * files holding a line of each (`episode_days`), only those files are read, and only those episodes' lines kept;
 * `refOf` reads each episode's people as of today. An index from before that table throws `REBUILDING`.
 */
export async function readEpisodesWith(
  ref: string,
  refOf: (ref: string) => string
) {
  let rows: { day: string; episode: string }[];
  try {
    rows =
      readIndex((db) =>
        db
          .query<{ day: string; episode: string }, [string]>(
            "select episode, day from episode_days where episode in (select episode from episode_people where person = ?)"
          )
          .all(ref)
      ) ?? [];
  } catch (e) {
    throw new Error(REBUILDING, { cause: e });
  }
  const theirs = new Set(rows.map((r) => r.episode));
  const days = [...new Set(rows.map((r) => r.day))].toSorted();
  const lines = (await readEpisodeFiles(days))
    .map((x) => x.line)
    .filter((m) => theirs.has(m.id));
  return episodesNow(lines, readCorrections())
    .filter((m) => m.people.some((p) => refOf(p.ref) === ref))
    .toSorted((a, b) => daysOf(a)[0].localeCompare(daysOf(b)[0]));
}

/** Which of `ids` are standing episodes, as the index lists them (`searched_texts` holds every one): a bounded read. */
export const readStandingEpisodes = (ids: readonly string[]) =>
  readIndex((db) =>
    db
      .query<{ id: string }, [string]>(
        "select id from searched_texts where id in (select value from json_each(?))"
      )
      .all(JSON.stringify(ids))
      .map((r) => ({ id: r.id, people: [] }))
  ) ?? [];

/**
 * The episode `id` as it stands (`episodesNow`), or none, from the day files the index names for it (`episode_days`)
 * and every day file written since the index was built (a line revised or added since: `readStaleness` ignores
 * episodes). No index, or one from before `episode_days`, reads every day.
 */
export async function readStandingEpisode(id: string) {
  let indexed: { at?: string; days: string[] } | null = null;
  try {
    indexed = readIndex((db) => ({
      at: db.query<{ at: string }, []>("select at from rebuilt").get()?.at,
      days: db
        .query<{ day: string }, [string]>(
          "select day from episode_days where episode = ?"
        )
        .all(id)
        .map((r) => r.day),
    }));
  } catch {
    // An index from before `episode_days`: read every day below.
  }
  if (!indexed?.at) {
    return (await episodesWhere((m) => m.id === id))[0];
  }
  const builtAt = Date.parse(indexed.at);
  const since = (await filesIn(EPISODES))
    .filter(
      (n) =>
        (statSync(join(EPISODES, n), { throwIfNoEntry: false })?.mtimeMs ?? 0) >
        builtAt
    )
    .map((n) => n.slice(0, -".jsonl".length));
  const days = [...new Set([...indexed.days, ...since])].toSorted();
  const lines = (await readEpisodeFiles(days))
    .map((x) => x.line)
    .filter((m) => m.id === id);
  return episodesNow(lines, readCorrections())[0];
}
