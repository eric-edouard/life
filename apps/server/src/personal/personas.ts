import { join } from "node:path";
import { z } from "zod";
import { hasAddOn } from "../core/add-ons";
import { DAY, daysBefore } from "../core/clock";
import { readJson } from "../core/files";
import { endingAtNewest } from "../core/lists";
import { deletionsNow } from "../memory/corrections/corrections";
import { isHiddenUntilRedone } from "../memory/corrections/deletions";
import { OWNER } from "../memory/identity/read-truth";
import { readVoiceUnitsForPeople } from "../memory/index/memory-reads";
import { pagedNow, YEARS } from "../memory/people/closeness";
import type { PairCounts } from "../memory/people/exchange-counts";
import {
  exchangeCountsOf,
  pairCountsOf,
} from "../memory/people/exchange-counts";
import { readPeopleStamp } from "../memory/people/people-stamp";
import type { People } from "../memory/people/read-people";
import { readPeople } from "../memory/people/read-people";
import { meContext } from "../memory/runs/model-context";
import {
  begin,
  derivedRecordWriter,
  inBatches,
  inputsOf,
  isDue,
  readsOf,
  replyLines,
} from "../memory/runs/run";
import { MEMORY, pagePath } from "../memory/store/memory-paths";
import { localDate, time } from "../memory/time/zone-store";
import type { PeriodDeps } from "../memory/units/changed-periods";
import {
  directChatsBy,
  readChangedPeriods,
  readChatMonths,
  readChatPersons,
  readChatSenders,
  readPeriodEvents,
} from "../memory/units/changed-periods";
import { foundQuotesAt } from "../memory/units/quote-check";
import {
  earliestOf,
  isDirect,
  kindOf,
  readySources,
  safely,
  tables,
} from "../memory/units/sources";
import { dayUnitId } from "../memory/units/unit-ids";
import { messageLine } from "../memory/units/unit-lines";
import { spokenLines } from "../memory/units/unit-words";
import { clip, isFrozen, speakerOf, textOf } from "../memory/units/units";
import { callCharsOf } from "../models/llm";
import { readOwnerName } from "../models/prompt-parts";
import type { FoundQuote } from "../records/fields";
import { storedRecordOf } from "../records/fields";
import { GIST_MAX, Persona, PersonaLine } from "../records/persona";
import type { SourceEvent } from "../records/source";
import { chatGroups } from "../records/source";
import type { Unit } from "../records/unit";
import { openStore } from "../sources/voice-server/voice-store";

// `bun life memory personas`: what each person with a page is like, wants and can give, what keeps happening between them
// and the owner,
// and how each writes to the other (docs/architecture.md, "The pipeline"); his own across everyone and his own writing
// (his notes, his imported assistant chats). One call per person reads what passed between them over the 3 years ending
// at their newest day (never today: the clock moving alone changes nothing): their 1:1 messages and the group chat-days
// they wrote in (every month of their chats, through the changed-periods cursor), and his recorded conversations where they spoke (the
// stored units, words read only when due), whole when it fits one call (`callCharsOf`), else sampled across the years
// (`sampleOf`), with their page and code's counts over those 1:1 messages (`exchange-counts.ts`), and writes the
// persona whole when something new was said, at most once a week (a rate cap beside the rule). Every quote is checked
// against what was shown. Nothing is sent.

/** What each person with a page is like, wants and can give, and what keeps happening between them and him, one file per person. */
export const PERSONAS = join(MEMORY, "personas");
/** A persona's key in a deletion's `shown`. */
export const personaShownKeyOf = (ref: string) => `persona:${ref}`;
export const personaPath = (ref: string) =>
  join(PERSONAS, `${ref.slice("person:".length)}.json`);

const PERSONA_PROMPT = "memory-persona.v3";
/** Characters of their page shown (Life's own text). */
const PAGE_MAX = 20_000;
/** How old a persona gets before new messages rebuild it: people change slowly; the situation reads it each night against the newest days (his choice, 8 Nov). */
const REBUILD_AFTER = 7 * DAY;
/** A line seen on fewer days is `thin`; one whose newest quote is older than a year is `old`. */
const SOLID_DAYS = 3;
const OLD_AFTER_DAYS = 365;

/**
 * Someone's persona; none when there is none, when it was written in an older shape (then it is due), or when it was shown
 * words he deleted (hidden until it is redone: absent, it is due now, past its rebuild's rate cap). An unknown shape
 * throws (`storedRecordOf`).
 */
export const readPersona = (ref: string) => {
  const p = storedRecordOf(Persona, readJson(personaPath(ref)));
  return p &&
    !isHiddenUntilRedone(personaShownKeyOf(ref), p.built, deletionsNow())
    ? p
    : null;
};

/** How well a line is backed, from its quotes' days: a pattern seen once is a guess, one not seen for a year may be over. */
export function backingOf(quotes: FoundQuote[], today: string) {
  const days = [...new Set(quotes.map((q) => localDate(q.at)))].sort();
  const newest = days.at(-1);
  if (newest && newest < daysBefore(today, OLD_AFTER_DAYS)) {
    return "old" as const;
  }
  return days.length >= SOLID_DAYS ? ("solid" as const) : ("thin" as const);
}

const quoted = (quotes: FoundQuote[]) =>
  quotes.length > 0
    ? ` E.g. ${quotes.map((q) => `"${q.text}" (${localDate(q.at)})`).join(", ")}`
    : "";

/** A persona's readings of the person and what is between them, without the writing lines (those are for drafting). */
export const readingsOf = (lines: PersonaLine[]) =>
  lines.flatMap((l) => (l.facet === "writes" ? [] : [l]));

/** What the situation's call is shown of a person's persona: its readings, each with its backing; undefined while the add-on is off. */
export const readPersonaReadings = (ref: string, today: string) =>
  hasAddOn("personas")
    ? readingsOf(readPersona(ref)?.lines ?? []).map((l) => ({
        backing: backingOf(l.quotes, today),
        facet: l.facet,
        text: l.text,
      }))
    : undefined;

/**
 * A persona as a reader shows it: its gist, then the readings under Persona, each with its backing; its writing lines are
 * not shown (the communication styles are, `memory/communication-styles/communication-styles.ts`). Nothing when there is none.
 */
export function personaBlock(
  persona: Pick<Persona, "gist" | "lines"> | null,
  today: string
) {
  const lines = persona?.lines ?? [];
  const readings = readingsOf(lines);
  const owner = readOwnerName();
  return [
    ...(readings.length > 0
      ? [
          `Persona (what they are like, want and can give, and what keeps happening between them and ${owner}, read every ${REBUILD_AFTER / DAY} days from 3 years of their messages, group chats and ${owner}'s recordings with them; solid: seen on ${SOLID_DAYS} days or more, thin: fewer, old: not seen for a year):`,
          `- in short: ${persona?.gist}`,
          ...readings.map(
            (l) =>
              `- ${l.facet} (${backingOf(l.quotes, today)}): ${l.text}${quoted(l.quotes)}`
          ),
          "",
        ]
      : []),
  ];
}

/** One message or recorded turn as the persona call is shown it: who said it ("me" or their name). */
interface Shown {
  at: string;
  deleted: boolean;
  fromMe: boolean;
  text: string;
  who: string;
}

/** Where a day was between them: their 1:1 chat or mail thread, a group chat both are in, his recordings, or (his own persona) what he wrote for himself. */
type DayKind = "direct" | "group" | "own_writing" | "spoken";

/** What a sample weighs a day by: its characters, and how much happened in it. */
interface Sampled {
  day: string;
  eventful: number;
  size: number;
}

/** One day of one chat, mail thread or recorded conversation shown: with whom, its messages. */
interface ShownDay extends Sampled {
  kind: DayKind;
  messages: Shown[];
  source: Unit["source"];
  /** Its unit's id (a chat-day's `dayUnitId`, a recorded conversation-day's): what the call read, as its `reads` count. */
  unit: string;
  with: string;
}

const sizeOf = (messages: Shown[]) =>
  messages.reduce((n, m) => n + m.text.length + 20, 0);

/** Events as days, one per chat-day (`dayUnitId`), oldest first; a day says more with each message and each one deleted. */
export function shownDaysOf(
  events: SourceEvent[],
  kind: DayKind,
  whoOf: (e: SourceEvent) => string,
  withOf: (e: SourceEvent) => string
) {
  return [
    ...Map.groupBy(
      events.toSorted((a, b) => a.at.localeCompare(b.at)),
      dayUnitId
    ).values(),
  ].map((list): ShownDay => {
    const first = list[0] as SourceEvent;
    const messages = list.map((e) => ({
      at: e.at,
      deleted: !!e.deleted,
      fromMe: e.fromMe,
      text: textOf(e),
      who: whoOf(e),
    }));
    return {
      day: localDate(first.at),
      eventful: messages.length + 5 * messages.filter((m) => m.deleted).length,
      kind,
      messages,
      size: sizeOf(messages),
      source: first.source,
      unit: dayUnitId(first),
      with: withOf(first),
    };
  });
}

/**
 * The days a persona reads, oldest first, to `budget` characters: the newest fifth, then the rest shared evenly by year,
 * each month's most eventful day in turn, so what keeps repeating shows across the years.
 */
export function sampleOf<T extends Sampled>(all: T[], budget: number) {
  const days = all.toSorted((a, b) => b.day.localeCompare(a.day));
  const taken = new Set<T>();
  let used = 0;
  const take = (list: T[], upTo: number) => {
    for (const d of list) {
      if (!taken.has(d) && used + d.size <= upTo) {
        taken.add(d);
        used += d.size;
      }
    }
  };
  take(days, budget / 5);
  // The rest shared evenly by year, the years with least first so what a small year leaves goes to the others.
  const years = [
    ...Map.groupBy(
      days.filter((d) => !taken.has(d)),
      (d) => d.day.slice(0, 4)
    ).values(),
  ].toSorted(
    (a, b) =>
      a.reduce((n, d) => n + d.size, 0) - b.reduce((n, d) => n + d.size, 0)
  );
  for (const [i, year] of years.entries()) {
    // Each month's most eventful day in turn, then each month's next: eventful days, spread across the year.
    const months = [
      ...Map.groupBy(year, (d) => d.day.slice(0, 7)).values(),
    ].map((m) => m.toSorted((a, b) => b.eventful - a.eventful));
    const turns = Math.max(...months.map((m) => m.length));
    take(
      Array.from({ length: turns }, (_, k) =>
        months.flatMap((m) => m[k] ?? [])
      ).flat(),
      used + (budget - used) / (years.length - i)
    );
  }
  return days.filter((d) => taken.has(d)).toReversed();
}

/** The day as the prompt reads it: each message `HH:MM <who>: text[ (deleted)]`. */
const linesOf = (d: ShownDay) =>
  d.messages.map((m) => messageLine(time(m.at), m.who, m.text, m.deleted));

/** A day as the prompt reads it. */
const dayInput = (d: ShownDay) => ({
  day: d.day,
  kind: d.kind,
  lines: linesOf(d),
  source: d.source,
  with: d.with,
});

/** A recorded conversation-day before its sample has read its words; a chapter (`isFrozen`) the voice server holds no turns of is its summary. */
interface Recording extends Sampled {
  unit: Unit;
}

/** ponytail: a turn's characters, guessed before its words are read; the words read are then held to the budget. */
const TURN_CHARS = 120;

/** His recorded conversation-days among `units` (stored, not dropped, people as of today) where one of `refs` spoke. */
export const personaRecordingsOf = (units: Unit[], refs: Set<string>) =>
  units.flatMap((u): Recording[] =>
    kindOf(u.source) === "voice" && u.people.some((p) => refs.has(p))
      ? [
          {
            day: u.date,
            eventful: u.stats.items,
            size: u.stats.items * TURN_CHARS,
            unit: u,
          },
        ]
      : []
  );

/**
 * The sampled recordings with their words (`spokenLines`), his and `refs`' turns only, days kept in order to `budget`
 * characters; a chapter's words too while the voice server holds its turns, else its title and summary as context, never quoted.
 */
export async function readSpoken(
  recordings: Recording[],
  refs: Set<string>,
  people: Pick<People, "resolve" | "truth">,
  named: (ref: string) => string,
  budget: number,
  open = openStore
) {
  const spoken = await spokenLines(
    recordings.map((r) => r.unit),
    people.resolve,
    people.truth,
    open
  );
  const hasWords = (u: Unit) => (spoken.get(u.id)?.length ?? 0) > 0;
  const live = recordings.flatMap((r) => (hasWords(r.unit) ? [r.unit] : []));
  let used = 0;
  // Newest first, as the sample keeps them: a low guess of their length cuts the oldest.
  const days = live.toReversed().flatMap((u): ShownDay[] => {
    const messages = betweenOf(
      spoken.get(u.id) ?? [],
      refs,
      (l) => l.speaker
    ).map((l) => ({
      at: l.at,
      deleted: false,
      fromMe: l.speaker === OWNER,
      text: l.text,
      who: named(l.speaker),
    }));
    const size = sizeOf(messages);
    if (messages.length === 0 || used + size > budget) {
      return [];
    }
    used += size;
    return [
      {
        day: u.date,
        eventful: messages.length,
        kind: "spoken",
        messages,
        size,
        source: u.source,
        unit: u.id,
        with: [
          ...new Set(messages.flatMap((m) => (m.fromMe ? [] : [m.who]))),
        ].join(", "),
      },
    ];
  });
  const summarised = recordings.filter(
    (r) => isFrozen(r.unit) && !hasWords(r.unit)
  );
  return {
    days: days.toReversed(),
    recorded: summarised.map((r) => ({
      day: r.day,
      summary: r.unit.summary,
      title: r.unit.title,
    })),
    // The same summaries as units, for the call's `reads`.
    recordedUnits: summarised.map((r) => ({
      source: r.unit.source,
      unit: r.unit.id,
    })),
  };
}

/** What passed between him and `refs` in one group chat-day or recording: his and their lines, when they said anything. */
export const betweenOf = <T>(
  list: T[],
  refs: Set<string>,
  speaker: (x: T) => string
) =>
  list.some((x) => refs.has(speaker(x)))
    ? list.filter((x) => speaker(x) === OWNER || refs.has(speaker(x)))
    : [];

/** His group chat-days: a chat its source calls a group (`isDirect`), never a 1:1 whose person is not known yet. */
export function groupDaysOf(
  events: SourceEvent[],
  said: Map<SourceEvent, string>
) {
  const chats = chatGroups(
    events.filter((e) => kindOf(e.source) === "chat")
  ).values();
  const groups = [...chats].flatMap((list) => {
    const [first] = list;
    const others = new Set(
      list.flatMap((e) => (e.fromMe ? [] : [said.get(e)]))
    );
    return first && !isDirect(first.source, first.chat, others.size)
      ? list
      : [];
  });
  return [...Map.groupBy(groups, dayUnitId).values()];
}

/** The four lists a persona reads, for one subject. */
interface PersonaDays {
  groups: ShownDay[];
  recordings: Recording[];
  writing: ShownDay[];
  written: ShownDay[];
}

/** The YEARS years of those lists that end at the newest day of all four, never at today. */
export function personaWindowOf(days: PersonaDays): PersonaDays {
  const kept = new Set<Sampled>(
    endingAtNewest(Object.values(days).flat(), (d) => d.day, YEARS * 365)
  );
  return {
    groups: days.groups.filter((d) => kept.has(d)),
    recordings: days.recordings.filter((d) => kept.has(d)),
    writing: days.writing.filter((d) => kept.has(d)),
    written: days.written.filter((d) => kept.has(d)),
  };
}

/**
 * What a persona call is shown before any recording's words are read, and what decides whether it runs: the sample of
 * the windowed days, the recordings sampled, the counts over the 1:1 messages of the windowed days (`direct`, the
 * person's 1:1 events; none for him), the name. Nothing of today, the page or the stored persona.
 */
export function personaShownOf(
  t: PersonaDays & { ref: string },
  direct: SourceEvent[],
  person: string,
  room: number
) {
  const sample = sampleOf<Recording | ShownDay>(
    [...t.written, ...t.groups, ...t.writing, ...t.recordings],
    room
  );
  // A chat-day names its unit's id too: only its messages tell it from a recording.
  const days = sample.filter((d): d is ShownDay => "messages" in d);
  const heard = sample.filter((d): d is Recording => !("messages" in d));
  const windowed = new Set(t.written.map((d) => d.day));
  const counts: PairCounts | null =
    t.ref === OWNER
      ? null
      : pairCountsOf(
          exchangeCountsOf(direct.filter((e) => windowed.has(localDate(e.at))))
        );
  return {
    days,
    heard,
    shown: {
      counts,
      days: days.map(dayInput),
      heard: heard.map((r) => `${r.unit.id}:${r.unit.hash}`),
      person,
    },
  };
}

const ReplyLine = z.object({
  facet: z.string(),
  quotes: z.array(z.string()).catch([]),
  text: z.string(),
});

/**
 * The reply's lines, each quote kept only as words found in a chat message or a recorded turn the call was shown (a
 * mail's text holds quoted history), with the message's time. A line with no quote found goes (persona-line-needs-a-quote:
 * the page and older summaries only point to the days, never back a line alone), as does one of no known shape or a
 * writing line (how each writes is the communication styles').
 */
export function personaLines(reply: unknown, days: ShownDay[]) {
  const quotable = days
    .filter((d) => kindOf(d.source) !== "mail")
    .flatMap((d) => d.messages);
  return replyLines(reply, ReplyLine).flatMap(({ facet, quotes, text }) => {
    const found = foundQuotesAt(quotes, quotable);
    const l = PersonaLine.safeParse({ facet, quotes: found, text });
    return l.success && l.data.facet !== "writes" && found.length > 0
      ? [l.data]
      : [];
  });
}

const readPage = async (ref: string) =>
  clip(
    await Bun.file(pagePath(ref))
      .text()
      .catch(() => ""),
    PAGE_MAX
  );

const isTimeEligible = (last: Persona | null, now: Date) =>
  !last || now.getTime() - Date.parse(last.built) >= REBUILD_AFTER;

/**
 * What personas keep with the changed-periods cursor: the prompt and people stamp it read with, and when his own was
 * last read whole (`ownerReadAt`): his own writing has no cursor, so an unchanged one is read again only a week later.
 * The string stamp it replaced reads as stale: one full read.
 */
const PersonaCursor = z.object({
  ownerReadAt: z.string().optional(),
  stamp: z.string(),
});

async function readOwnWriting(now: Date, unread: string[]) {
  const floorByName = new Map<string, Date>(
    readySources()
      .filter((s) => s.kind === "own_writing")
      .map((s) => {
        const earliest = earliestOf(s);
        return [
          s.name,
          earliest
            ? new Date(earliest)
            : new Date(
                `${daysBefore(localDate(now.toISOString()), YEARS * 366)}T00:00:00.000Z`
              ),
        ] as const;
      })
  );
  return (
    await Promise.all(
      Object.entries(tables().OWN_WRITING).map(([name, read]) =>
        safely(
          name,
          () =>
            read(
              floorByName.get(name) ??
                new Date(
                  `${daysBefore(localDate(now.toISOString()), YEARS * 366)}T00:00:00.000Z`
                )
            ),
          unread
        )
      )
    )
  ).flat();
}

/**
 * The night's personas: nothing is read while no paged person is past `REBUILD_AFTER`. Then, through the changed-periods
 * cursor (`memory/units/changed-periods.ts`), each eligible person's stored `inputs` (`persona_inputs`) stand for those
 * whose chats, recordings and people did not move and who are not due by them; the rest (and him, whose persona reads
 * everyone) are read again from every month of their chats and judged by today's `isDue`.
 */
export async function personas(
  o: { refuseWhenOff?: boolean } = {},
  deps?: PeriodDeps
) {
  if (!hasAddOn("personas")) {
    if (o.refuseWhenOff) {
      throw new Error("the `personas` add-on is off");
    }
    return { failed: 0, personas: 0, removed: 0, unchanged: 0, written: 0 };
  }
  const step = await begin("persona", "main", { prompt: PERSONA_PROMPT });
  const people = await readPeople();
  const paged = await pagedNow(people);
  const existing = new Map([...paged].map((ref) => [ref, readPersona(ref)]));
  const timeEligible = [...paged].filter((ref) =>
    isTimeEligible(existing.get(ref) ?? null, step.now)
  );
  const writer = derivedRecordWriter();
  // When every paged person's persona is within `REBUILD_AFTER` (not due), no source, cursor, `OWN_WRITING` or
  // voice-unit read; still prune unpaged files. Nothing is committed, so every change waits for its person.
  const pruneOnly = async () =>
    step.end({
      ...(await writer.prune(PERSONAS, new Set([...paged].map(personaPath)))),
      personas: paged.size,
    });
  if (timeEligible.length === 0) {
    return await pruneOnly();
  }
  const periods = readChangedPeriods("personas", {}, deps);
  const unread = [...periods.failed];
  if (unread.length > 0) {
    return step.end({ unread, written: 0 });
  }
  const was = PersonaCursor.safeParse(periods.state).data;
  let ownerReadAt: string | undefined = was?.ownerReadAt;
  // addons-persona-owner-weekly: his unchanged persona stays old; read whole within the week, he is not read again.
  const isOwnerRead =
    ownerReadAt !== undefined &&
    step.now.getTime() - Date.parse(ownerReadAt) < REBUILD_AFTER;
  const eligible = timeEligible.filter((ref) => ref !== OWNER || !isOwnerRead);
  if (eligible.length === 0) {
    return await pruneOnly();
  }
  // Read his own writing only when `OWNER` is time-eligible for a rebuild (never on every night).
  const own = eligible.includes(OWNER)
    ? await readOwnWriting(step.now, unread)
    : [];
  if (unread.length > 0) {
    return step.end({ unread, written: 0 });
  }
  // Voice units come from index.sqlite (`unit_lines` + `unit_people_raw`), never whole `readUnits()`.
  const voiceRefs = eligible.includes(OWNER)
    ? [...paged].filter((r) => r !== OWNER)
    : eligible;
  const units = readVoiceUnitsForPeople(voiceRefs, people);
  const others = new Set([...paged].filter((ref) => ref !== OWNER));
  const refsOf = (ref: string) => (ref === OWNER ? others : new Set([ref]));
  const heardOf = (ref: string) =>
    personaRecordingsOf(units, refsOf(ref))
      .map((r) => `${r.unit.id}:${r.unit.hash}`)
      .join(",");
  const { db } = periods;
  const stamp = JSON.stringify([PERSONA_PROMPT, readPeopleStamp()]);
  const isFresh = !periods.cold && was?.stamp === stamp;
  const persons = readChatPersons(db, people.resolve);
  const chatsOf = personChatsOf(persons, readChatSenders(db), people.resolve);
  const stored = new Map(
    db
      .query<{ heard: string; inputs: string; ref: string }, []>(
        "select * from persona_inputs"
      )
      .all()
      .map((r) => [r.ref, r])
  );
  const isMoved = (ref: string) =>
    [...refsOf(ref)].some((r) =>
      [...(chatsOf.get(r) ?? [])].some((c) => periods.chats.has(c))
    );
  const keepPaths = new Set(
    [...paged]
      .filter((ref) => !eligible.includes(ref) && existing.get(ref) !== null)
      .map(personaPath)
  );
  const redo = eligible.filter((ref) => {
    const row = stored.get(ref);
    const isStill =
      ref !== OWNER &&
      isFresh &&
      row !== undefined &&
      row.heard === heardOf(ref) &&
      !isMoved(ref) &&
      !isDue(existing.get(ref) ?? null, row.inputs, step.now, REBUILD_AFTER);
    if (isStill) {
      keepPaths.add(personaPath(ref));
    }
    return !isStill;
  });
  const forget = db.query("delete from persona_inputs where ref = ?");
  // addons-persona-moved-while-waiting: the commit below moves the cursor past everyone's changes, so a person not
  // read now whose chats moved (or any, on a stale stamp) loses their stored inputs and is read whole once eligible.
  for (const ref of paged) {
    if (!redo.includes(ref) && (!isFresh || isMoved(ref))) {
      forget.run(ref);
    }
  }
  const chatMonths = readChatMonths(db);
  const read = readPeriodEvents(
    new Set(
      redo.flatMap((ref) =>
        [...refsOf(ref)].flatMap((r) =>
          [...(chatsOf.get(r) ?? [])].flatMap((c) => chatMonths.get(c) ?? [])
        )
      )
    ),
    deps
  );
  if (read.failed.length > 0) {
    return step.end({ unread: read.failed, written: 0 });
  }
  const { events } = read;
  const direct = directChatsBy(events, persons);
  const said = new Map(
    events.map((e) => [e, speakerOf(e.source, e, people.resolve)])
  );
  const named = (ref: string) => (ref === OWNER ? "me" : people.nameOf(ref));
  const whoOf = (e: SourceEvent) => named(said.get(e) ?? OWNER);
  const groupDays = groupDaysOf(events, said);
  const groupsWith = (refs: Set<string>) =>
    shownDaysOf(
      groupDays.flatMap((list) =>
        betweenOf(list, refs, (e) => said.get(e) ?? "")
      ),
      "group",
      whoOf,
      (e) => `${e.chatName ?? e.chat} (group)`
    );
  const targets = redo.flatMap((ref) => {
    // His own reads him with everyone who has a page, each day named by whom it is with.
    const refs = refsOf(ref);
    const written = [...refs].flatMap((r) =>
      shownDaysOf(direct.get(r) ?? [], "direct", whoOf, () => people.nameOf(r))
    );
    const groups = groupsWith(refs);
    const writing =
      ref === OWNER
        ? shownDaysOf(
            own,
            "own_writing",
            () => named(OWNER),
            (e) => e.chatName ?? e.chat
          )
        : [];
    const recordings = personaRecordingsOf(units, refs);
    const days = personaWindowOf({ groups, recordings, writing, written });
    if (Object.values(days).some((list) => list.length > 0)) {
      keepPaths.add(personaPath(ref));
      return [{ ...days, ref, refs }];
    }
    forget.run(ref);
    return [];
  });
  await inBatches(targets, step, (t, dir) =>
    step.attempt(
      async () => {
        // Everything, when it fits one call (it does today); else one sample across the years of all of it.
        const room = callCharsOf(step.llm);
        const { days, heard, shown } = personaShownOf(
          t,
          direct.get(t.ref) ?? [],
          t.ref === OWNER ? OWNER : people.nameOf(t.ref),
          room
        );
        // What was said decides whether it is due, not the page (rewritten most nights); a recording's words are read
        // only then.
        const inputs = inputsOf(PERSONA_PROMPT, shown);
        db.run("insert or replace into persona_inputs values (?, ?, ?)", [
          t.ref,
          inputs,
          heardOf(t.ref),
        ]);
        if (
          !isDue(existing.get(t.ref) ?? null, inputs, step.now, REBUILD_AFTER)
        ) {
          if (t.ref === OWNER) {
            ownerReadAt = step.now.toISOString();
          }
          return;
        }
        const spoken = await readSpoken(
          heard,
          t.refs,
          people,
          named,
          room - days.reduce((n, d) => n + d.size, 0)
        );
        const all = [...days, ...spoken.days].toSorted((a, b) =>
          a.day.localeCompare(b.day)
        );
        // Nothing left to read (a recording whose turns were all someone else's): no call, nothing written.
        if (all.length === 0 && spoken.recorded.length === 0) {
          return;
        }
        const input = {
          counts: shown.counts,
          days: all.map(dayInput),
          page: await readPage(t.ref),
          person: shown.person,
          recorded: spoken.recorded,
        };
        const reply = await step.ask({
          context: meContext(people.truth),
          dir,
          input,
          prompt: PERSONA_PROMPT,
          reads: readsOf([...all, ...spoken.recordedUnits]),
        });
        const lines = personaLines(reply, all);
        const gist = z
          .string()
          .trim()
          .min(1)
          .safeParse((reply as { gist?: unknown } | null)?.gist);
        // A reply with no line or no gist is a failed call: the last persona stays (one in an older shape is shown as none
        // until a run succeeds), the next run retries.
        if (lines.length === 0 || !gist.success) {
          throw new Error("no persona line or gist");
        }
        const persona: Persona = {
          built: step.now.toISOString(),
          gist: clip(gist.data, GIST_MAX),
          inputs,
          lines,
          madeBy: step.madeBy(PERSONA_PROMPT),
          page: t.ref,
          schemaVersion: 2,
        };
        await writer.write(personaPath(t.ref), persona);
      },
      { page: t.ref }
    )
  );
  // A persona whose person lost their page, or with whom nothing was written or said, goes.
  const counts = await writer.prune(PERSONAS, keepPaths);
  periods.commit({ ownerReadAt, stamp });
  return step.end({ ...counts, personas: keepPaths.size });
}

/**
 * Each person's chats a persona reads, by ref: their 1:1 chats (`readChatPersons`), and every other chat they wrote in
 * (its senders as its whole history names them), from the store alone.
 */
function personChatsOf(
  persons: Map<string, string>,
  senders: Map<string, string[]>,
  resolve: People["resolve"]
) {
  const out = new Map<string, Set<string>>();
  const add = (ref: string, chat: string) =>
    out.set(ref, (out.get(ref) ?? new Set()).add(chat));
  for (const [chat, list] of senders) {
    const one = persons.get(chat);
    if (one) {
      add(one, chat);
      continue;
    }
    const source = chat.split("|")[0] as SourceEvent["source"];
    for (const s of list) {
      const ref = resolve(s, source);
      if (ref) {
        add(ref, chat);
      }
    }
  }
  return out;
}
