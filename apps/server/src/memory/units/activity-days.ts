import { MIN, minutes } from "../../core/clock";
import { count } from "../../core/lists";
import { redact } from "../../core/redact";
import type { SourceEvent } from "../../records/source";
import {
  addressBeyond,
  ocrText,
  WEB,
} from "../../sources/shared/activity-text";
import { deletionsNow } from "../corrections/corrections";
import { deletedEventsOf, isGone } from "../corrections/deletions";
import {
  localDate,
  offsetAt,
  readZones,
  time,
  windowRanges,
} from "../time/zone-store";
import { kindOf } from "./sources";
import { dayUnitId } from "./unit-ids";

/** A clipped stint still has the id and date of its original source record for deletion. */
function visibleStint(
  original: SourceEvent,
  deleted: ReturnType<typeof deletionsNow>
) {
  const [event] = deletedEventsOf("screen", [original], deleted);
  if (!event) {
    return undefined;
  }
  const opened = event.id.slice(event.id.lastIndexOf("/") + 1);
  const at =
    opened.includes("T") && Number.isFinite(Date.parse(opened))
      ? opened
      : event.at;
  return isGone(dayUnitId({ ...event, at }), deleted) ? undefined : event;
}

/** Split screen stints at each boundary of their local dates, keeping each interval's day and start key. */
export function screenDayStintRuns(
  events: SourceEvent[]
): { day?: string; event: SourceEvent; start?: string }[] {
  const dates = new Map<string, ReturnType<typeof windowRanges>>();
  let deleted: ReturnType<typeof deletionsNow> | undefined;
  return events.flatMap((original) => {
    if (kindOf(original.source) !== "screen") {
      return [{ event: original }];
    }
    deleted ??= deletionsNow();
    const event = visibleStint(original, deleted);
    if (!event) {
      return [];
    }
    if (typeof event.until !== "string" || event.until === "") {
      const day = localDate(event.at);
      return [{ day, event, start: event.at }];
    }
    const intervals: { day: string; event: SourceEvent; start: string }[] = [];
    let { at } = event;
    while (at < event.until) {
      const day = localDate(at);
      let ranges = dates.get(day);
      if (!ranges) {
        ranges = windowRanges({ from: day, to: day }, readZones());
        dates.set(day, ranges);
      }
      const currentAt = at;
      const range = ranges.find(
        (r) =>
          (r.from === undefined || r.from === "" || r.from <= currentAt) &&
          currentAt < r.to
      );
      const end = range?.to;
      const until =
        typeof end === "string" && end !== "" && end < event.until
          ? end
          : event.until;
      const fragment = { ...event, at, until };
      if (!isGone(dayUnitId(fragment), deleted)) {
        intervals.push({ day, event: fragment, start: range?.from ?? at });
      }
      at = until;
    }
    return intervals;
  });
}

/** Split screen stints at each boundary of their local dates, leaving other events unchanged. */
export const screenDayStints = (events: SourceEvent[]): SourceEvent[] =>
  screenDayStintRuns(events).map((r) => r.event);

/** A device-day's stints this long are its lines; shorter ones count in its totals only. */
const LINE_STINT = 5 * MIN;

/** A device-day's time by app and website, then stints of 5 minutes or more; its headline counts app time. */
export function deviceDayText(list: SourceEvent[]) {
  const sorted = list.toSorted((a, b) => a.at.localeCompare(b.at));
  const length = (e: SourceEvent) =>
    Date.parse(e.until ?? e.at) - Date.parse(e.at);
  const lines = sorted.filter((e) => length(e) >= LINE_STINT);
  const totals = [...Map.groupBy(sorted, (e) => e.text)]
    .map(([what, l]) => ({ ms: l.reduce((n, e) => n + length(e), 0), what }))
    .filter((t) => t.ms >= MIN)
    .sort((a, b) => b.ms - a.ms);
  const apps = totals.filter((t) => !t.what.startsWith(WEB));
  const [top] = apps;
  const body = [
    `Time: ${totals.map((t) => `${t.what} ${minutes(t.ms)}`).join(", ")}`,
    ...lines.map((e) => `${time(e.at)}–${time(e.until ?? e.at)} ${e.text}`),
  ].join("\n");
  const headline = `${minutes(apps.reduce((n, t) => n + t.ms, 0))} in apps${top ? `, most ${top.what} ${minutes(top.ms)}` : ""}`;
  return { body, headline, lines };
}

/** A measurement-day's nights and workouts, each with its own start and end. */
export function measurementDayText(list: SourceEvent[]) {
  const lines = list.toSorted((a, b) => a.at.localeCompare(b.at));
  const body = lines
    .map((e) => `${time(e.at)}–${time(e.until ?? e.at)} ${e.text}`)
    .join("\n");
  return { body, headline: lines.map((e) => e.text).join("; "), lines };
}

/** Photos taken this long after the one before, or somewhere else, are another line of their day. */
const PHOTO_GAP = 30 * MIN;
/** The scene labels a line of photos shows: the most common among them. */
const SCENES_SHOWN = 5;

/** The most common of `values`, first seen first among equals. */
const commonest = (values: string[], n: number) =>
  [...Map.groupBy(values, (v) => v)]
    .toSorted((a, b) => b[1].length - a[1].length)
    .slice(0, n)
    .map(([v]) => v);

/** "2 photos, 1 video". */
function tally(photos: { video?: true }[]) {
  const videos = photos.filter((p) => p.video).length;
  return [
    ...(photos.length > videos ? [count(photos.length - videos, "photo")] : []),
    ...(videos > 0 ? [count(videos, "video")] : []),
  ].join(", ");
}

/** One line of a photo-day: photos taken together at one place, with what Photos and he say of them. */
function photoLine(group: SourceEvent[]) {
  const [first] = group;
  const last = group.at(-1);
  if (!(first && last)) {
    return "";
  }
  const photos = group.flatMap((e) => (e.photo ? [e.photo] : []));
  const located = photos.find(
    (p) =>
      p.point !== undefined || (p.address !== undefined && p.address !== "")
  );
  const names = photos.flatMap((p) => p.pictured.map((x) => x.name));
  const favorites = photos.filter((p) => p.favorite).length;
  // Photos names a zone "GMT+0700", never as Life does: it shows only when its offset is not the one Life dated the day in.
  const zones = new Set(
    group.flatMap((e) =>
      e.photo !== undefined &&
      typeof e.photo.zone === "string" &&
      e.photo.zone !== "" &&
      e.photo.offset !== undefined &&
      e.photo.offset * 1000 !== offsetAt(e.at)
        ? [e.photo.zone]
        : []
    )
  );
  const words = ocrText([...new Set(photos.flatMap((p) => p.ocr ?? []))]);
  const descriptions = new Set(photos.flatMap((p) => p.description ?? []));
  return [
    time(first.at) === time(last.at)
      ? time(first.at)
      : `${time(first.at)}–${time(last.at)}`,
    first.photo?.place,
    addressBeyond({ address: located?.address, place: first.photo?.place }),
    located?.point &&
      `${located.point.lat.toFixed(4)}, ${located.point.lon.toFixed(4)}`,
    tally(photos),
    commonest(
      photos.flatMap((p) => p.scenes),
      SCENES_SHOWN
    ).join(", "),
    names.length > 0 && `with ${[...new Set(names)].join(", ")}`,
    favorites > 0 && `★ ${favorites}`,
    zones.size > 0 && `zone ${[...zones].join(", ")}`,
    ...photos.flatMap((p) =>
      typeof p.caption === "string" && p.caption !== ""
        ? [`"${p.caption}"`]
        : []
    ),
    words && `text: ${words}`,
    ...[...descriptions].map((d) => `described: ${d}`),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * A photo-day: its photos in lines of those taken within half an hour at one place (his library's moment), each with the
 * place, address and coordinates, how many, the commonest scenes, who is pictured, favourites, a zone Life did not date
 * the day in, his captions, the words found in them and Life's descriptions of them. Redacted, as the words of any source are.
 */
export function photoDayText(list: SourceEvent[]) {
  const lines = list.toSorted((a, b) => a.at.localeCompare(b.at));
  const groups: SourceEvent[][] = [];
  for (const e of lines) {
    const group = groups.at(-1);
    const previous = group?.at(-1);
    if (
      group &&
      previous &&
      Date.parse(e.at) - Date.parse(previous.at) <= PHOTO_GAP &&
      previous.photo?.place === e.photo?.place
    ) {
      group.push(e);
    } else {
      groups.push([e]);
    }
  }
  const places = [...new Set(lines.flatMap((e) => e.photo?.place ?? []))];
  return {
    body: redact(groups.map(photoLine).join("\n")),
    headline: [tally(lines.flatMap((e) => e.photo ?? [])), places.join(", ")]
      .filter(Boolean)
      .join(" · "),
    lines,
  };
}
