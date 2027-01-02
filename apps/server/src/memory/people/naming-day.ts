import { DAY, daysBefore, iso } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { settings } from "../../core/settings";
import type { SourceEvent } from "../../records/source";
import { readCalendarEvents } from "../../sources/calendar/google-calendar-events";
import type { Stay } from "../../voice-server/voice-server-places";
import type { NamingQueueItem } from "../../voice-server/voice-server-speakers";
import {
  ownAnswerOf,
  readNamingQueueNow,
  readSpeakerVoices,
  voiceKey,
  voiceNamesOf,
} from "../../voice-server/voice-server-speakers";
import { readStore, withCaughtUpStore } from "../../voice-server/voice-store";
import { observationStatusOf } from "../corrections/status-folds";
import { readObservationsForDays } from "../index/memory-reads";
import { chunks } from "../runs/run";
import { dayStart, localDate } from "../time/zone-store";
import { callWindowsOf, isAnsweredCall } from "../units/call-line";
import { readUnitDays } from "../units/read-units";
import { enabledSources, kindOf, listening } from "../units/sources";
import type { HeardTurn } from "./closeness";
import { heardTurnsOf, readWithPeople } from "./closeness";
import { readDetails } from "./details";
import type { DayEvent } from "./naming-context";
import { companyMessagesOf, HEARD_WITHIN, scheduledOf } from "./naming-context";
import { peopleReadsOf } from "./people-reads";
import { staysOnDays } from "./places";
import type { People } from "./read-people";
import type { SpokenPart } from "./spoken-conversations";

/** Adds `v` to the set of `k` in `m`. */
export const addTo = <K, V>(m: Map<K, Set<V>>, k: K, v: V) =>
  m.set(k, (m.get(k) ?? new Set<V>()).add(v));

/**
 * The timed events of his calendar (`appointmentsCalendar`'s, the one Google calendar Life is given) on each of `dates`,
 * Life's own (`lifeOutput`) left out, each with its guests but him, a room and those who declined (his yes of 22 Nov
 * 2026), in one read from the first day to the last (a long backfill starts one gog, not one a day). Read only; none
 * when no calendar is set, `undefined` when it can't be read.
 */
async function readCalendarDay(
  dates: string[]
): Promise<DayEvent[] | undefined> {
  const cal = settings().appointmentsCalendar;
  const sorted = [...dates].sort();
  const [first, last] = [sorted[0], sorted.at(-1)];
  if (
    !(
      cal &&
      typeof first === "string" &&
      first !== "" &&
      typeof last === "string" &&
      last !== ""
    )
  ) {
    return [];
  }
  const days = dates.map(
    (d) => [dayStart(d), dayStart(daysBefore(d, -1))] as const
  );
  const isOnADay = (at: string, until: string) =>
    days.some(
      ([from, to]) =>
        Date.parse(at) < to.getTime() && Date.parse(until) > from.getTime()
    );
  try {
    const listed = await readCalendarEvents(
      cal.calendar,
      cal.account,
      dayStart(first).toISOString(),
      dayStart(daysBefore(last, -1)).toISOString()
    );
    return listed.flatMap((e) => {
      const start = e.start?.dateTime;
      const end = e.end?.dateTime;
      return typeof start === "string" &&
        start !== "" &&
        typeof end === "string" &&
        end !== "" &&
        isOnADay(start, end) &&
        e.extendedProperties?.private?.lifeOutput === undefined
        ? [
            {
              at: iso(Date.parse(start)),
              guests: (e.attendees ?? []).flatMap((a) =>
                a.self === true ||
                a.resource === true ||
                a.responseStatus === "declined"
                  ? []
                  : [{ email: a.email, name: a.displayName }]
              ),
              title: e.summary ?? "",
              until: iso(Date.parse(end)),
            },
          ]
        : [];
    });
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "voice-naming.calendar" });
    return undefined;
  }
}

/**
 * Bounded stays (`staysOnDays`) over `dates`, chunked into 7-day calendar spans so multi-month runs never hit the
 * 200-stay cap. Read-only; returns empty on error so location outages never break voice naming.
 */
async function readStaysForDays(dates: string[]): Promise<Stay[]> {
  try {
    return await staysOnDays(dates);
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "voice-naming.visits" });
    return [];
  }
}

/**
 * Bounded Screen Time stints over `[from, to]` for pending parts' span. Read-only; returns empty on error.
 */
function readScreenForSpan(span?: [string, string]): SourceEvent[] {
  const stints = enabledSources().find((s) => s.stints)?.stints;
  if (!(span && stints)) {
    return [];
  }
  try {
    const [from, to] = span;
    return stints(new Date(from), new Date(to));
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
  for (const u of readUnitDays(dates).filter(
    (x) => kindOf(x.source) === "photos"
  )) {
    for (const p of u.people.map((x) => people.refOf(x, u.source))) {
      addTo(pictured, u.date, p);
    }
  }
  const facts = new Map<string, Set<string>>();
  const { observations, statusInputs } = await readObservationsForDays(
    peopleReadsOf(people),
    {
      dates,
    }
  );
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
  detailsFor: ReturnType<typeof readDetails>;
  /** The messages of each person's one-to-one chats and mail threads. */
  direct: Map<string, SourceEvent[]>;
  events: SourceEvent[];
  /** Persons in an active fact whose evidence is not a recording, by day. */
  facts: Map<string, Set<string>>;
  /** Turns of people in person whose voice his own answer named: who could be there, and which recognised name is doubted. */
  heard: { at: string; ref: string }[];
  /** `heard` and the turns the voice server recognised by sound: what a brief says of how often someone is there, never who could be (a wrong recognition would prove itself). */
  met: { at: string; ref: string }[];
  /** The newest name the voice server gave each person id (`voiceNamesOf`), for the id the directory does not know. */
  names: Map<string, string>;
  /** The people who spoke in person (`met`), by local day. */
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
 * The turns of people he heard in person, of the recordings since `since`, that did not fall inside a phone call he
 * picked up with that same person (`direct`: his one-to-one chats): `heard`, those of a voice his own answer named (the
 * voice server's `owner` basis, from `/speakers/voices` for each day with such a turn), and `met`, all of them: a turn is
 * named by his answer or by the voice server's sound, never a model's.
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
    const rows = await Promise.all(
      group.map((d) => readSpeakerVoices(new Date(d), new Date(d + DAY)))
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
  const inPerson = turns.filter((t) => !onCall(t));
  const isAnswered = (t: HeardTurn) => answered.has(`${t.job} ${t.id}`);
  const seen = (list: HeardTurn[]) =>
    list.map((t) => ({ at: t.at, ref: t.ref }));
  return {
    heard: seen(inPerson.filter(isAnswered)),
    met: seen(inPerson),
  };
}

export type NamingBasis = Awaited<ReturnType<typeof readNamingBasis>>;

const firstOf = (parts: SpokenPart[]) =>
  parts.reduce((a, p) => (p.at < a ? p.at : a), parts[0]?.at ?? "");

/**
 * What `isWorthNaming` reads, for every due part of a run: the naming queue and the messages since `HEARD_WITHIN`
 * before the first (single-pass `companyMessagesOf`). The rest is read only for the parts worth naming (`readNamingContext`).
 */
export async function readNamingBasis(
  parts: SpokenPart[],
  people: People,
  jobs: Set<string>,
  chats?: SourceEvent[]
) {
  const queue = new Map(
    (await readNamingQueueNow(jobs)).flatMap((item) =>
      item.voices.map((v) => [voiceKey(v.jobId, v.speakerLabel), item] as const)
    )
  );
  const since = new Date(Date.parse(firstOf(parts)) - HEARD_WITHIN);
  const sinceIso = since.toISOString();
  const events = chats
    ? chats.filter((e) => e.at >= sinceIso)
    : (await readWithPeople(since)).events;
  return {
    ...companyMessagesOf(events, people.resolve),
    events,
    people,
    queue,
    since,
  };
}

/**
 * The whole voice-naming context of a run, read once over `basis` for the parts worth naming (bounded days/visits/screen);
 * `undefined` when his calendar can't be read, so nothing is stored without it and a later run asks again.
 */
export async function readNamingContext(
  { company, direct, events, people, queue, since }: NamingBasis,
  parts: SpokenPart[],
  open = readStore
): Promise<NamingContext | undefined> {
  if (!listening()) {
    return undefined;
  }
  const first = firstOf(parts);
  const last = parts.reduce(
    (a, p) => (p.until > a ? p.until : a),
    parts[0]?.until ?? ""
  );
  const turns = await withCaughtUpStore(
    (store) => heardTurnsOf(store, people.resolve, since),
    open
  );
  const { heard, met } = await readHeardInPerson(turns, direct);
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
  const { calendar, ...days } = await readNamingDays(
    [...new Set(parts.map((p) => p.day))],
    people,
    span
  );
  if (!calendar) {
    return undefined;
  }
  return {
    calendar,
    callDays,
    company,
    ...days,
    detailsFor: readDetails(people),
    direct,
    events,
    heard,
    met,
    names: voiceNamesOf(turns),
    onDay: heardOnDayOf(met),
    people,
    queue,
  };
}
