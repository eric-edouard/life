import { join } from "node:path";
import { keptReader } from "../../core/file-read-cache";
import { filesIn } from "../../core/files";
import { rowsOf } from "../../core/jsonl";
import type { Correction } from "../../records/correction";
import { Episode } from "../../records/episode";
import { hiding, readCorrections } from "../corrections/corrections";
import { deletionsOf } from "../corrections/deletions";
import { EPISODES } from "../store/memory-paths";
import { daysOf } from "../time/zone-time";

/** One day's episode lines, kept until its file changes: the matters' readers (polled by his app) parse only the days rewritten since. */
const episodeDay = keptReader((path) => rowsOf(path, Episode));

/** Every episode line in memory/episodes/, oldest day first. Rows are shared between calls: callers never mutate them. */
export const readEpisodes = async () =>
  (await filesIn(EPISODES)).flatMap((n) => episodeDay(join(EPISODES, n)));

/** The episode lines of these days' files (all when none are named), each with its file's day: the index's `episode_days`. */
export const readEpisodeFiles = async (days?: readonly string[]) =>
  (days ?? (await filesIn(EPISODES)).map((n) => n.slice(0, -6))).flatMap(
    (day) =>
      episodeDay(join(EPISODES, `${day}.jsonl`)).map((line) => ({ day, line }))
  );

/** Each episode as it stands: its line from the latest day that read it, with the units (and copies) of every day's line, in day order; never one the owner said is wrong or unimportant (an episode is on no page: any such correction hides it). */
export const episodesNow = (lines: Episode[], corrections: Correction[]) => {
  const gone = deletionsOf(corrections).refs;
  return [...Map.groupBy(lines, (m) => m.id).values()].flatMap((ls) => {
    const m = ls.at(-1) as Episode;
    const all = (k: "copies" | "units") =>
      [...new Set(ls.flatMap((l) => l[k]))].filter((u) => !gone.has(u));
    const units = all("units");
    // Gone: he deleted the episode, or every unit of it.
    return hiding(corrections, m.id).length > 0 ||
      gone.has(m.id) ||
      units.length === 0
      ? []
      : [{ ...m, copies: all("copies"), units }];
  });
};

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
