import { daysBefore, HOUR } from "../../core/clock";
import { digest } from "../../core/hash";
import { redact } from "../../core/redact";
import type { Episode } from "../../records/episode";
import type { Unit } from "../../records/unit";
import { conversationsBetween } from "../../voice-server/voice-server-conversations";
import type { Stay } from "../../voice-server/voice-server-places";
import { visits } from "../../voice-server/voice-server-places";
import { withCaughtUpStore } from "../../voice-server/voice-store";
import type { Draft, MapPlace } from "../appointments/calendar-events";
import {
  DESCRIPTION_MAX,
  googleMapsUrlOf,
  locationOf,
  mapLinksOf,
} from "../appointments/calendar-events";
import { episodesNow } from "../corrections/status-folds";
import { readBy } from "../episodes/read-episodes";
import { loadTruth } from "../identity/read-truth";
import {
  readEpisodeLinesForWindow,
  readEpisodesByIds,
} from "../index/memory-reads";
import { episodeText } from "../pages/doubts";
import { stayOf, where } from "../people/places";
import { readPeople } from "../people/read-people";
import { readIndex } from "../store/read-index";
import { localDate, time } from "../time/zone-store";
import {
  episodeRangesOf,
  episodeSpanOf,
  readEpisodeUnits,
} from "../units/episode-span";
import { listening, safely } from "../units/sources";
import { clip, conversationLabel } from "../units/units";
import { voiceNames } from "../units/voice-units";

// The Past calendar (his request, 21 Oct): what it should hold. Every episode, as an event with what happened, who,
// where he was (the voice server's stays), the conversations recorded, what Life noted and every unit it was read from. A
// one-way projection of the episodes: each event carries its episode's id and a hash of what it shows,
// an episode that changed is written again, one gone (hidden, or read again as something else) is deleted.
// `host/outputs/past-calendar.ts` writes it.

// ponytail: an episode goes on the calendar 2 h after it ends, so the voice server has its stays: they are read once, when it
// is written, and are not in its hash. Hash them (a read per episode each tick) if late stays turn out to matter.
const SETTLE = 2 * HOUR;
// The description's layout, in the hash: a new one writes every event again (21 Nov 2026: the map links).
const LAYOUT = 2;

interface PastEvent {
  of: string;
  published?: { from: string; to: string };
}

interface Known {
  /** Each unit's episode, of every episode (`readBy`): a fact shows under it only. */
  byEpisode: ReadonlyMap<string, Episode>;
  nameOf: (ref: string) => string;
  /** What Life noted, by unit: the observations that show. */
  noted: Map<string, string[]>;
  units: Map<string, Unit>;
}

/**
 * The events the calendar should hold of `episodes`: those ended (`SETTLE` ago) by `now`. They may overlap (his
 * decision, 2 Nov): a big episode holds the smaller ones that happened inside it.
 */
export function drafts(
  episodes: Episode[],
  k: Known,
  now: Date,
  since?: Date,
  held: PastEvent[] = []
) {
  const byEpisode = Map.groupBy(held, (e) => e.of);
  const invalid = new Set<string>();
  const events = episodes
    .flatMap((m) => {
      const copies = byEpisode.get(m.id);
      const published = copies?.length === 1 ? copies[0]?.published : undefined;
      let when = episodeSpanOf(m, k.units);
      if (
        published &&
        !(
          typeof when.from === "string" &&
          when.from !== "" &&
          typeof when.to === "string" &&
          when.to !== ""
        )
      ) {
        const prior = episodeSpanOf(m, k.units, published);
        // Both published edges must still fit this episode before either can stand in for missing evidence.
        if (prior.from === published.from && prior.to === published.to) {
          when = prior;
        }
      }
      const end = episodeRangesOf(when).at(-1)?.to;
      if (
        !(
          typeof when.from === "string" &&
          when.from !== "" &&
          typeof when.to === "string" &&
          when.to !== ""
        ) ||
        end === undefined ||
        end + SETTLE > now.getTime()
      ) {
        // A held event we cannot safely republish may still expose a deleted unit.
        invalid.add(m.id);
        return [];
      }
      return !since || end > since.getTime()
        ? [{ allDay: when.allDay, from: when.from, m, to: when.to }]
        : [];
    })
    .map(({ m, ...when }) => {
      const units = m.units.flatMap((id) => k.units.get(id) ?? []);
      const noted = [
        ...new Set(
          m.units.flatMap((id) =>
            k.byEpisode.get(id) === m ? (k.noted.get(id) ?? []) : []
          )
        ),
      ];
      const text = [
        m.what,
        "",
        episodeText(m, k.nameOf),
        ...(noted.length > 0
          ? ["", "What Life noted:", ...noted.map((t) => `- ${t}`)]
          : []),
        "",
        `Read from ${units.length} unit${units.length === 1 ? "" : "s"}:`,
        ...units
          .toSorted((a, b) => a.start.localeCompare(b.start))
          .map(
            (u) =>
              `- ${u.date} ${time(u.start)} ${u.source} · ${clip(u.title, 100)}${typeof u.summary === "string" && u.summary !== "" ? `: ${clip(u.summary, 200)}` : ""}`
          ),
      ].join("\n");
      const draft = {
        ...when,
        of: m.id,
        place: m.place,
        summary:
          typeof m.place === "string" &&
          m.place !== "" &&
          !m.title.toLowerCase().includes(m.place.toLowerCase())
            ? `${m.title} · ${m.place}`
            : m.title,
        text,
      };
      return {
        ...draft,
        hash: digest("sha1", JSON.stringify([LAYOUT, draft]), 12),
      };
    });
  return { events, invalid };
}

const stayPlaceOf = (s: Stay): MapPlace => ({
  latitude: s.latitude,
  longitude: s.longitude,
  name: s.place ?? null,
});

/** A timed event's stays (read when it is written) and conversations, as description lines, and its place: the stay where he was most of it, else the episode's place. */
async function located(
  d: Draft,
  talks: { id: string; names: string[]; start_at: string }[]
) {
  const stays = (await visits({ from: d.from, to: d.to }))
    .filter((s) => s.arrivedAt < d.to && (s.leftAt ?? d.to) > d.from)
    .toSorted((a, b) => a.arrivedAt.localeCompare(b.arrivedAt));
  const longest = stayOf(d.from, d.to, stays);
  return {
    lines: [
      ...(stays.length > 0
        ? [
            "",
            "Where he was (voice server):",
            ...stays.map(
              (s) =>
                `- ${time(s.arrivedAt)}–${typeof s.leftAt === "string" && s.leftAt !== "" ? time(s.leftAt) : "…"} ${where(s)} ${googleMapsUrlOf(stayPlaceOf(s)) ?? ""}`
            ),
          ]
        : []),
      ...(talks.length > 0
        ? [
            "",
            "Conversations recorded:",
            ...talks.map(
              (c) => `- ${conversationLabel(c.start_at, c.names)} (${c.id})`
            ),
          ]
        : []),
    ],
    place: longest ? stayPlaceOf(longest) : { name: d.place },
  };
}

/**
 * Read the current evidence once. Project it after listing the calendar, so a held event can supply its bounds;
 * null before the index exists (what Life noted is read there, in its order: that of `observationsNow`).
 */
export async function readPastEvents(now: Date, since: Date) {
  const people = await readPeople();
  // A coarse written date limits unit I/O. drafts applies the exact cutoff after resolving the edges.
  const earliest = daysBefore(localDate(since.toISOString()), 2);
  const lines = readEpisodeLinesForWindow({ from: earliest, to: "9999-12-31" });
  const episodes = episodesNow(lines, people.corrections);
  const shown = episodes.filter((m) => (m.end ?? m.start ?? m.day) >= earliest);
  const ids = new Set(shown.map((m) => m.id));
  // An episode line's units are of its day (episodes.ts reads a day's units).
  const units = readEpisodeUnits(shown, [
    ...new Set(lines.filter((l) => ids.has(l.id)).map((l) => l.day)),
  ]);
  const noted = readIndex((db) =>
    db
      .query<{ text: string; unit: string }, [string]>(
        "select unit, text from observations where unit in (select value from json_each(?)) order by rowid"
      )
      .all(JSON.stringify([...units.keys()]))
  );
  if (!noted) {
    return null;
  }
  const k: Known = {
    byEpisode: readBy(episodes),
    nameOf: people.nameOf,
    noted: new Map(
      [...Map.groupBy(noted, (o) => o.unit)].map(([u, os]) => [
        u,
        os.map((o) => o.text),
      ])
    ),
    units,
  };
  return (held: PastEvent[] = []) => {
    const { events, invalid } = drafts(shown, k, now, since, held);
    const knownIds = new Set(episodes.map((m) => m.id));
    const olderHeld = held
      .map((h) => h.of)
      .filter((id) => !(knownIds.has(id) || invalid.has(id)));
    const olderKept =
      olderHeld.length > 0
        ? readEpisodesByIds(olderHeld, people.corrections).map((m) => m.id)
        : [];
    return {
      drafts: events,
      kept: new Set([
        ...episodes.filter((m) => !invalid.has(m.id)).map((m) => m.id),
        ...olderKept,
      ]),
    };
  };
}

/** Each draft with the description and location it is written with, one at a time (stays are read as it comes). */
export async function* described(fresh: Draft[]) {
  // The store is read before any network call, so it is never held open across them.
  const byId = voiceNames(await loadTruth());
  const talks = listening()
    ? await safely(
        "voice",
        () =>
          withCaughtUpStore((store) =>
            fresh.map((d) =>
              d.allDay ? [] : conversationsBetween(store, d.from, d.to, byId)
            )
          ),
        []
      )
    : [];
  for (const [i, d] of fresh.entries()) {
    const { lines, place } = d.allDay
      ? { lines: [], place: { name: d.place } }
      : await located(d, talks[i] ?? []);
    yield { d, ...writtenOf(d, place, lines) };
  }
}

/**
 * The description and location an event is written with: its text and `lines`, clipped to leave room for the map
 * links of its place, then those links whole.
 */
export function writtenOf(d: Draft, place: MapPlace, lines: string[]) {
  const maps = mapLinksOf(place)
    .map((l) => `\n${l}`)
    .join("");
  const body = clip(
    redact([d.text, ...lines].join("\n")),
    DESCRIPTION_MAX - maps.length
  );
  return {
    description: `${body}${maps ? `\n${maps}` : ""}\n\nEpisode ${d.of}, written by Life.`,
    location: locationOf(place),
  };
}
