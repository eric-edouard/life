import { daysBefore, HOUR, iso } from "../../core/clock";
import type { Episode } from "../../records/episode";
import type { Unit } from "../../records/unit";
import {
  dayStart,
  readZones,
  wallMinuteRanges,
  windowRanges,
} from "../time/zone-store";
import { daysOf } from "../time/zone-time";
import { readUnitsFor } from "./read-units";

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
  const end = m.end?.includes(" ") === true ? instant(m.end, zone) : "";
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

/** Choose a written minute's occurrence from the citations. At the end, include the evidence inside that minute. */
function historicalMinute(
  local: string | null,
  edge: "start" | "end",
  ids: string[],
  units: UnitBounds,
  published?: string
) {
  if (local?.includes(" ") !== true) {
    return undefined;
  }
  const ranges = wallMinuteRanges(local).map((r) => ({
    from: Date.parse(r.from),
    to: Date.parse(r.to),
  }));
  const cited = ids.flatMap((id) => {
    const u = units.get(id);
    return u ? [{ end: Date.parse(u.end), start: Date.parse(u.start) }] : [];
  });
  let [range] = ranges;
  let publishedAt: number | undefined;
  if (ranges.length > 1) {
    const atEdge = ranges.filter((r) =>
      cited.some((u) => r.from <= u[edge] && u[edge] < r.to)
    );
    const supported = atEdge.length
      ? atEdge
      : ranges.filter((r) =>
          cited.some((u) => u.start < r.to && u.end >= r.from)
        );
    if (cited.length === ids.length && supported.length === 1) {
      [range] = supported;
    } else {
      // Published bounds are evidence for that event only, and must still fit the possible occurrences.
      const at = Date.parse(published ?? "");
      range = (supported.length ? supported : ranges).find((r) =>
        edge === "start" ? r.from === at : r.from <= at && at <= r.to
      );
      publishedAt = at;
    }
  }
  if (!range) {
    return undefined;
  }
  let bound = publishedAt ?? range.from;
  if (edge === "end") {
    const { to } = range;
    for (const u of cited) {
      if (u.start < to) {
        bound = Math.max(bound, Math.min(to, u.end));
      }
    }
  }
  return iso(bound);
}

/** Written dates stay dates. Timed edges resolve independently, so a known start can still order an incomplete episode. */
export function episodeSpanOf(
  m: Pick<Episode, "day" | "start" | "end" | "units">,
  units: UnitBounds,
  published?: { from: string; to: string }
) {
  const { start, end } = m;
  if (
    !(start?.includes(" ") === true || end?.includes(" ") === true) &&
    (typeof end !== "string" || end === "" || (start ?? m.day) <= end)
  ) {
    return span(m);
  }
  const from = historicalMinute(
    start,
    "start",
    m.units,
    units,
    published?.from
  );
  const to =
    end === null && typeof from === "string" && from !== ""
      ? iso(Date.parse(from) + HOUR)
      : historicalMinute(end, "end", m.units, units, published?.to);
  return { allDay: false, from, to };
}

export type EpisodeSpan = ReturnType<typeof episodeSpanOf>;

/** Actual UTC intervals for a historical window. A written day can be skipped or visited twice. */
export function episodeRangesOf({ allDay, from, to }: EpisodeSpan) {
  if (
    !(
      typeof from === "string" &&
      from !== "" &&
      typeof to === "string" &&
      to !== "" &&
      from < to
    )
  ) {
    return [];
  }
  const ranges = allDay
    ? windowRanges({ from, to: daysBefore(to, 1) }, readZones())
    : [{ from, to }];
  return ranges.flatMap((r) =>
    typeof r.from === "string" && r.from !== ""
      ? [{ from: Date.parse(r.from), to: Date.parse(r.to) }]
      : []
  );
}

/** Project once per episode near the read. Two days cover the offsets on either side of a move and the open hour. */
export function readEpisodeSpans(all: Episode[], from: string, to: string) {
  const first = daysBefore(from, 2);
  const last = daysBefore(to, -2);
  const near = all.filter((m) => {
    const [a, b] = daysOf(m);
    return a <= b ? a <= last && b >= first : b <= last && a >= first;
  });
  const units = readEpisodeUnits(
    near.filter(
      (m) => m.start?.includes(" ") === true || m.end?.includes(" ") === true
    )
  );
  return new Map(near.map((m) => [m, episodeSpanOf(m, units)]));
}
