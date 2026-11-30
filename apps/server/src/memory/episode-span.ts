import { daysBefore, HOUR, iso, MIN } from "../core/clock";
import type { Episode } from "../records/episode";
import type { Unit } from "../records/unit";
import { daysOf, readUnitsFor } from "./memory-files";
import {
  dayStart,
  inDays,
  localTime,
  wallInstants,
  windowRanges,
} from "./zones";

// Appointments follow a civil clock. An episode happened in the owner's actual zone at each edge.

const instant = (local: string, zone?: string) => {
  const [day = "", hm] = local.split(" ");
  return dayStart(day, zone, hm).toISOString();
};

/**
 * A civil event: its timed start to its end (an hour when the sources don't say), else whole days. Its local
 * times are in `zone`, else the zone he was in then (`zoneAt`).
 */
export function span(m: Pick<Episode, "day" | "end" | "start">, zone?: string) {
  const start = m.start ?? m.day;
  if (!start.includes(" ")) {
    const last = (m.end ?? start).slice(0, 10);
    return {
      allDay: true,
      from: start,
      to: daysBefore(last > start ? last : start, -1),
    };
  }
  const from = instant(start, zone);
  const end = m.end?.includes(" ") ? instant(m.end, zone) : "";
  // ponytail: an hour when no end is known.
  const to = end > from ? end : new Date(Date.parse(from) + HOUR).toISOString();
  return { allDay: false, from, to };
}

/** A civil event's edge as an instant (ms): a day's start in his zone then, or the instant itself. */
export const edgeTime = (allDay: boolean, edge: string) =>
  (allDay ? dayStart(edge) : new Date(edge)).getTime();

/** All cited units in one read, including earlier days of an episode the night continued. */
export function readEpisodeUnits(
  episodes: Episode[],
  dates = episodes.flatMap((m) => [m.day, ...daysOf(m)])
) {
  const ids = [...new Set(episodes.flatMap((m) => m.units))];
  return new Map(readUnitsFor(ids, dates).map((u) => [u.id, u]));
}

type UnitBounds = ReadonlyMap<string, Pick<Unit, "start" | "end">>;

/** A repeated minute needs exactly one occurrence touching any cited unit, at the precision the episode kept. */
function historicalMinute(
  local: string | null,
  ids: string[],
  units: UnitBounds
) {
  if (!local?.includes(" ")) {
    return;
  }
  const candidates = wallInstants(local);
  if (candidates.length <= 1) {
    return candidates[0];
  }
  const cited = ids.flatMap((id) => units.get(id) ?? []);
  if (cited.length !== ids.length) {
    return;
  }
  const supported = candidates.filter((at) => {
    const minute = Date.parse(at);
    return cited.some((u) => {
      const overlap = Math.max(minute, Date.parse(u.start));
      // A move can cut the candidate minute short before the unit begins.
      return (
        overlap < minute + MIN &&
        overlap <= Date.parse(u.end) &&
        localTime(iso(overlap)) === local
      );
    });
  });
  return supported.length === 1 ? supported[0] : undefined;
}

/** Written dates stay dates. Timed edges resolve independently, so a known start can still order an incomplete episode. */
export function episodeSpanOf(
  m: Pick<Episode, "day" | "start" | "end" | "units">,
  units: UnitBounds
) {
  const { start, end } = m;
  if (
    (start || end) &&
    !start?.includes(" ") &&
    !end?.includes(" ") &&
    (!end || (start ?? m.day) <= end)
  ) {
    return span(m);
  }
  const from = historicalMinute(start, m.units, units);
  const to =
    end === null && from
      ? iso(Date.parse(from) + HOUR)
      : historicalMinute(end, m.units, units);
  return { allDay: false, from, to };
}

export type EpisodeSpan = ReturnType<typeof episodeSpanOf>;

/** Actual UTC intervals for a historical window. A written day can be skipped or visited twice. */
export function episodeRangesOf({ allDay, from, to }: EpisodeSpan) {
  if (!(from && to && from < to)) {
    return [];
  }
  const ranges = allDay
    ? windowRanges({ from, to: daysBefore(to, 1) })
    : [{ from, to }];
  return ranges.flatMap((r) =>
    r.from ? [{ from: Date.parse(r.from), to: Date.parse(r.to) }] : []
  );
}

/** Project once per episode near the read. Two days cover the offsets on either side of a move and the open hour. */
export function readEpisodeSpans(all: Episode[], from: string, to: string) {
  const near = all.filter(
    inDays({ from: daysBefore(from, 2), to: daysBefore(to, -2) })
  );
  const spans = new Map<Episode, EpisodeSpan>();
  const noUnits: UnitBounds = new Map();
  const pending: Episode[] = [];
  for (const m of near) {
    const when = episodeSpanOf(m, noUnits);
    spans.set(m, when);
    if (
      (m.start?.includes(" ") && !when.from) ||
      (m.end?.includes(" ") && !when.to)
    ) {
      pending.push(m);
    }
  }
  // Ordinary dates need no unit files. Read evidence for all unresolved minutes in one batch.
  const units = readEpisodeUnits(pending);
  for (const m of pending) {
    spans.set(m, episodeSpanOf(m, units));
  }
  return spans;
}
