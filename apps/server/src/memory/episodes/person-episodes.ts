import { readCorrections } from "../corrections/corrections";
import { episodesNow } from "../corrections/status-folds";
import { readEpisodesByIds } from "../index/memory-reads";
import { readIndex } from "../store/read-index";
import { daysOf } from "../time/zone-time";
import { readEpisodeFiles } from "./read-episodes";

// A person's episodes, and one episode, read through `LIFE_STATE_DIR/memory/index.sqlite` (`episode_days`, `episode_people`,
// `episode_lines`): never every day of episodes.

/** Said when the index predates `episode_days`: it is rebuilt by `reindex()`. */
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
  } catch (error) {
    throw new Error(REBUILDING, { cause: error });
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

/** The episode `id` as it stands (`episodesNow`), or none, read from `index.sqlite` with id-closure. */
export function readEpisode(id: string) {
  return Promise.resolve(readEpisodesByIds([id], readCorrections())[0]);
}
