import { join } from "node:path";

import { keptReader } from "../../core/file-read-cache";
import { filesIn } from "../../core/files";
import { rowsOf } from "../../core/jsonl";
import { Episode } from "../../records/episode";
import { readCorrections } from "../corrections/corrections";
import { episodesNow } from "../corrections/status-folds";
import { EPISODES } from "../store/memory-paths";
import { daysOf } from "../time/zone-time";

/** One day's episode lines, kept until its file changes: the matters' readers (polled by his app) parse only the days rewritten since. */
const episodeDay = keptReader((path) => rowsOf(path, Episode));

/** Every episode line in memory/episodes/, oldest day first. Rows are shared between calls: callers never mutate them. */
const readEpisodes = async () =>
  (await filesIn(EPISODES)).flatMap((n) => episodeDay(join(EPISODES, n)));

/** The episode lines of these days' files (all when none are named), each with its file's day: the index's `episode_days`. */
export const readEpisodeFiles = async (days?: readonly string[]) =>
  (days ?? (await filesIn(EPISODES)).map((n) => n.slice(0, -6))).flatMap(
    (day) =>
      episodeDay(join(EPISODES, `${day}.jsonl`)).map((line) => ({ day, line }))
  );

/**
 * Each unit's episode, the one its facts sit under: of the episodes holding it, the one reaching furthest forward (its
 * latest day), then the smallest (a dinner, not the trip around it), so a question is read with its answer.
 */
export const readBy = (episodes: Episode[]) =>
  new Map(
    episodes
      .toSorted(
        (a, b) => a.day.localeCompare(b.day) || b.units.length - a.units.length
      )
      .flatMap((m) => m.units.map((u) => [u, m] as const))
  );

/** The episodes as they stand now that `keep` keeps, by when they happen. */
// ponytail: every episode line is held (≈25 MB at 10 years, parsed once per changed day, `readEpisodes`) and every day
// file is stat'ed per read: `day` needs them all (`readBy`); a person's read goes through the index (`readEpisodesWith`).
export const episodesWhere = async (keep: (m: Episode) => boolean) => {
  const [lines, corrections] = await Promise.all([
    readEpisodes(),
    readCorrections(),
  ]);
  return episodesNow(lines, corrections)
    .filter(keep)
    .toSorted((a, b) => daysOf(a)[0].localeCompare(daysOf(b)[0]));
};
