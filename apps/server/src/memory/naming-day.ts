import { DAY, daysBefore, iso } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { settings } from "../core/settings";
import type { SourceEvent } from "../records/source";
import { readCalendarEvents } from "../sources/google-calendar-events";
import { readScreen } from "../sources/screen";
import {
  openStore,
  type Stay,
  visits,
  withStore,
} from "../sources/voice-server";
import {
  type NamingQueueItem,
  ownAnswerOf,
  readNamingQueueNow,
  readVoices,
  voiceKey,
  voiceNamesOf,
} from "../sources/voice-speakers";
import { type HeardTurn, heardTurnsOf, readWithPeople } from "./closeness";
import { readDetailsOf } from "./details";
import { observationStatusOf, readUnitsOf } from "./memory-files";
import {
  companyMessagesOf,
  type DayEvent,
  HEARD_WITHIN,
  scheduledOf,
} from "./naming-context";
import { chunks } from "./run";
import { enabledSources, kindOf } from "./sources";
import type { SpokenPart } from "./spoken-conversations";
import { callWindowsOf, isAnsweredCall } from "./units";
import { observationsNow, type People } from "./who";
import { dayStart, localDate } from "./zones";

/** Adds `v` to the set of `k` in `m`. */
export const addTo = <K, V>(m: Map<K, Set<V>>, k: K, v: V) =>
  m.set(k, (m.get(k) ?? new Set<V>()).add(v));

/**
 * The timed events of his calendar (`appointmentsCalendar`'s, the one Google calendar Life is given) on each of `dates`,
 * Life's own (`lifeOutput`) left out, each with its guests but him, a room and those who declined (his yes of 22 Nov
 * 2026). Read only; none when it can't be read.
 */
async function readCalendarDay(dates: string[]): Promise<DayEvent[]> {
  const cal = settings().appointmentsCalendar;
  if (!cal) {
    return [];
  }
  try {
    const listed = await Promise.all(
      dates.map((d) =>
        readCalendarEvents(
          cal.calendar,
          cal.account,
          dayStart(d).toISOString(),
          dayStart(daysBefore(d, -1)).toISOString()
        )
      )
    );
    return listed.flat().flatMap((e) =>
      e.start?.dateTime &&
      e.end?.dateTime &&
      e.extendedProperties?.private?.lifeOutput === undefined
        ? [
            {
              at: iso(Date.parse(e.start.dateTime)),
              guests: (e.attendees ?? []).flatMap((a) =>
                a.self || a.resource || a.responseStatus === "declined"
                  ? []
                  : [{ email: a.email, name: a.displayName }]
              ),
              title: e.summary ?? "",
              until: iso(Date.parse(e.end.dateTime)),
            },
          ]
        : []
    );
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "voice-naming.calendar" });
    return [];
  }
}

/**
 * Bounded stays (`visits`) over `dates`, chunked into 7-day spans so multi-month runs never hit the 200-stay cap.
 * Read-only; returns empty on error so location outages never break voice naming.
 */
async function readStaysForDays(dates: string[]): Promise<Stay[]> {
  if (dates.length === 0) {
    return [];
  }
  const sorted = [...new Set(dates)].sort();
  try {
    const out: Stay[] = [];
    for (const group of chunks(sorted, 7)) {
      const from = dayStart(group[0] as string).toISOString();
      const to = dayStart(daysBefore(group.at(-1) as string, -1)).toISOString();
      // biome-ignore lint/performance/noAwaitInLoops: bounded 7-day chunks
      const found = await visits({ from, to });
      out.push(...found);
    }
    return [...new Map(out.map((s) => [JSON.stringify(s), s])).values()];
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "voice-naming.visits" });
    return [];
  }
}

/**
 * Bounded Screen Time stints over `[from, to]` for pending parts' span. Read-only; returns empty on error.
 */
function readScreenForSpan(span?: [string, string]): SourceEvent[] {
  if (!(span && enabledSources().some((s) => s.name === "screen"))) {
    return [];
  }
  try {
    const [from, to] = span;
    return readScreen(new Date(from), undefined, undefined, new Date(to));
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "voice-naming.screen" });
    return [];
  }
}

/**
 * What the voice naming reads of each of `dates`: the people pictured in a photo of it, those in an active fact of it and
 * those in an active plan for it, that no recording is evidence of, the events of his calendar (`readCalendarDay`),
 * bounded stays (`visits`), and bounded Screen Time stints over `span`.
 */
export async function readNamingDays(
  dates: string[],
  people: People,
  span?: [string, string]
) {
  const pictured = new Map<string, Set<string>>();
  for (const u of readUnitsOf(dates).filter((x) => x.source === "photos")) {
    for (const p of u.people.map((x) => people.refOf(x, u.source))) {
      addTo(pictured, u.date, p);
    }
  }
  const facts = new Map<string, Set<string>>();
  const { observations, statusInputs } = await observationsNow(people);
  const active = observations.filter(
    (o) =>
      kindOf(o.source.channel) !== "voice" &&
      observationStatusOf(o, statusInputs).state === "active"
  );
  for (const o of active.filter((x) => dates.includes(x.date))) {
    for (const s of o.subjects) {
      addTo(facts, o.date, s);
    }
  }
  const scheduled = scheduledOf(active, dates, people.truth);
  const [calendar, stays] = await Promise.all([
    readCalendarDay(dates),
    readStaysForDays(dates),
  ]);
  const screen = readScreenForSpan(span);
  return { calendar, facts, pictured, scheduled, screen, stays };
}

/** What every part is read against, read once for a run. */
export interface NamingContext {
  /** The timed events of his calendar on the parts' days (`readCalendarDay`). */
  calendar: DayEvent[];
  /** The local days each person spoke on a call he picked up, by person ref, sorted. */
  callDays: Map<string, string[]>;
  /** The messages of each person's one-to-one and group chats (`companyMessagesOf`). */
  company: Map<string, SourceEvent[]>;
  detailsFor: ReturnType<typeof readDetailsOf>;
  /** The messages of each person's one-to-one chats and mail threads. */
  direct: Map<string, SourceEvent[]>;
  events: SourceEvent[];
  /** Persons in an active fact whose evidence is not a recording, by day. */
  facts: Map<string, Set<string>>;
  heard: { at: string; ref: string }[];
  /** The newest name the voice server gave each person id (`voiceNamesOf`), for the id the directory does not know. */
  names: Map<string, string>;
  /** The people who spoke in person, by local day. */
  onDay: Map<string, Set<string>>;
  people: People;
  /** Persons in a photo, by day. */
  pictured: Map<string, Set<string>>;
  /** Voice's naming queue item of each voice in one (`voiceKey`): its group. */
  queue: Map<string, NamingQueueItem>;
  /** Persons in an active plan for a day (its `when`) whose evidence is not a recording, by that day, each with the plan's words. */
  scheduled: Map<string, Map<string, string>>;
  /** Bounded Screen Time stints overlapping the pending parts' span. */
  screen: SourceEvent[];
  /** Bounded stays (`visits`) over the pending parts' days. */
  stays: Stay[];
}

/** Who spoke in person on each local day. */
function heardOnDayOf(heard: { at: string; ref: string }[]) {
  const onDay = new Map<string, Set<string>>();
  for (const h of heard) {
    addTo(onDay, localDate(h.at), h.ref);
  }
  return onDay;
}

/**
 * The turns of people he heard in person, of the recordings since `since`: those of a voice his own answer named
 * (the voice server's `owner` basis, from `/speakers/voices` for each day with such a turn) that did not fall inside a phone
 * call he picked up with that same person (`direct`: his one-to-one chats).
 */
async function readHeardInPerson(
  turns: HeardTurn[],
  direct: Map<string, SourceEvent[]>
) {
  const answered = new Set<string>();
  const days = [
    ...new Set(turns.map((t) => Math.floor(Date.parse(t.at) / DAY) * DAY)),
  ];
  for (const group of chunks(days, 8)) {
    // biome-ignore lint/performance/noAwaitInLoops: a few days at a time
    const rows = await Promise.all(
      group.map((d) => readVoices(new Date(d), new Date(d + DAY)))
    );
    for (const r of rows.flat()) {
      const own = ownAnswerOf(r);
      if (own?.kind === "person") {
        answered.add(`${r.jobId} ${own.personId}`);
      }
    }
  }
  // ponytail: a call is of a one-to-one chat; a person on a group call is not caught
  const onCall = (t: HeardTurn) =>
    (direct.get(t.ref) ?? []).some((e) => {
      const at = Date.parse(t.at);
      return callWindowsOf(e).some(
        (span) =>
          (at >= Date.parse(span.at) ||
            (t.until !== null && Date.parse(t.until) > Date.parse(span.at))) &&
          at < Date.parse(span.until) &&
          span.at < span.until
      );
    });
  return turns.filter((t) => answered.has(`${t.job} ${t.id}`) && !onCall(t));
}

/** Reads the shared voice-naming context once for a run (single-pass `companyMessagesOf`, bounded days/visits/screen). */
export async function readNamingContext(
  parts: SpokenPart[],
  people: People,
  open = openStore,
  chats?: SourceEvent[]
): Promise<NamingContext> {
  const queue = new Map(
    (await readNamingQueueNow()).flatMap((item) =>
      item.voices.map((v) => [voiceKey(v.jobId, v.speakerLabel), item] as const)
    )
  );
  const first = parts.reduce(
    (a, p) => (p.at < a ? p.at : a),
    parts[0]?.at ?? ""
  );
  const last = parts.reduce(
    (a, p) => (p.until > a ? p.until : a),
    parts[0]?.until ?? ""
  );
  const since = new Date(Date.parse(first) - HEARD_WITHIN);
  const sinceIso = since.toISOString();
  const events = chats
    ? chats.filter((e) => e.at >= sinceIso)
    : (await readWithPeople(since)).events;
  const { company, direct } = companyMessagesOf(events, people.resolve);
  const turns = await withStore(
    (store) => heardTurnsOf(store, people.resolve, since),
    open
  );
  const heard = (await readHeardInPerson(turns, direct)).map((t) => ({
    at: t.at,
    ref: t.ref,
  }));
  const callDays = new Map(
    [...direct].map(([ref, list]) => [
      ref,
      [
        ...new Set(
          list.flatMap((e) => (isAnsweredCall(e) ? [localDate(e.at)] : []))
        ),
      ].sort(),
    ])
  );
  const span: [string, string] | undefined =
    first && last ? [first, last] : undefined;
  return {
    callDays,
    company,
    ...(await readNamingDays(
      [...new Set(parts.map((p) => p.day))],
      people,
      span
    )),
    detailsFor: readDetailsOf(people),
    direct,
    events,
    heard,
    names: voiceNamesOf(turns),
    onDay: heardOnDayOf(heard),
    people,
    queue,
  };
}
