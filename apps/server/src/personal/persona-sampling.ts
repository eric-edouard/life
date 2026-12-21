import { z } from "zod";

import { endingAtNewest } from "../core/lists";
import { OWNER } from "../memory/identity/read-truth";
import { YEARS } from "../memory/people/closeness";
import type { PairCounts } from "../memory/people/exchange-counts";
import {
  exchangeCountsOf,
  pairCountsOf,
} from "../memory/people/exchange-counts";
import type { People } from "../memory/people/read-people";
import { replyLines } from "../memory/runs/run";
import { localDate, time } from "../memory/time/zone-store";
import type { PeriodDeps } from "../memory/units/changed-periods";
import {
  directChatsBy,
  readPeriodEventsForChats,
} from "../memory/units/changed-periods";
import { foundQuotesAt } from "../memory/units/quote-check";
import { isDirect, kindOf } from "../memory/units/sources";
import { dayUnitId } from "../memory/units/unit-ids";
import { messageLine } from "../memory/units/unit-lines";
import { spokenLines } from "../memory/units/unit-words";
import { isFrozen, speakerOf, textOf } from "../memory/units/units";
import { PersonaLine } from "../records/persona";
import type { SourceEvent } from "../records/source";
import { chatGroups } from "../records/source";
import type { Unit } from "../records/unit";
import { openStore } from "../sources/voice-server/voice-store";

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
export interface ShownDay extends Sampled {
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
  ].flatMap((list): ShownDay[] => {
    const [first] = list;
    if (!first) {
      return [];
    }
    const messages = list.map((e) => ({
      at: e.at,
      deleted: e.deleted === true,
      fromMe: e.fromMe,
      text: textOf(e),
      who: whoOf(e),
    }));
    return [
      {
        day: localDate(first.at),
        eventful:
          messages.length + 5 * messages.filter((m) => m.deleted).length,
        kind,
        messages,
        size: sizeOf(messages),
        source: first.source,
        unit: dayUnitId(first),
        with: withOf(first),
      },
    ];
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
export const dayInput = (d: ShownDay) => ({
  day: d.day,
  kind: d.kind,
  lines: linesOf(d),
  source: d.source,
  with: d.with,
});

/** A recorded conversation-day before its sample has read its words; a chapter (`isFrozen`) the voice server holds no turns of is its summary. */
export interface Recording extends Sampled {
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
  const all: Sampled[] = [
    ...days.groups,
    ...days.recordings,
    ...days.writing,
    ...days.written,
  ];
  const kept = new Set<Sampled>(endingAtNewest(all, (d) => d.day, YEARS * 365));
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

/** A sampled persona subject ready for its LLM call (or skip if inputs did not change). */
export interface PersonaTarget {
  days: ShownDay[];
  heard: Recording[];
  ref: string;
  refs: Set<string>;
  shown: ReturnType<typeof personaShownOf>["shown"];
}

/** Collects every non-empty chat-month list needed across the subjects being rebuilt. */
export const monthsByChatOf = (
  redo: string[],
  refsOf: (ref: string) => Set<string>,
  chatsOf: Map<string, Set<string>>,
  chatMonths: Map<string, string[]>
): Map<string, string[]> => {
  const monthsByChat = new Map<string, string[]>();
  for (const ref of redo) {
    for (const r of refsOf(ref)) {
      for (const c of chatsOf.get(r) ?? []) {
        if (monthsByChat.has(c)) {
          continue;
        }
        const months = chatMonths.get(c);
        if (months && months.length > 0) {
          monthsByChat.set(c, months);
        }
      }
    }
  }
  return monthsByChat;
};

interface BuildPersonaTargetsInput {
  deps?: PeriodDeps;
  forget: (ref: string) => void;
  keep: (ref: string) => void;
  monthsByChat: Map<string, string[]>;
  named: (ref: string) => string;
  own: SourceEvent[];
  people: People;
  persons: Map<string, string>;
  redo: string[];
  refsOf: (ref: string) => Set<string>;
  room: number;
  units: Unit[];
}

/**
 * Reads period events and builds compact sampled targets in its own scope so raw events, direct maps and full history
 * days can be reclaimed before the LLM call batches run.
 */
export function buildPersonaTargets(input: BuildPersonaTargetsInput): {
  failed: string[];
  targets: PersonaTarget[];
} {
  const {
    deps,
    forget,
    keep,
    monthsByChat,
    named,
    own,
    people,
    persons,
    redo,
    refsOf,
    room,
    units,
  } = input;
  const read = readPeriodEventsForChats(monthsByChat, deps);
  if (read.failed.length > 0) {
    return { failed: read.failed, targets: [] };
  }
  const { events } = read;
  const direct = directChatsBy(events, persons);
  const said = new Map(
    events.map((e) => [e, speakerOf(e.source, e, people.resolve)])
  );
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
  const targets = redo.flatMap((ref): PersonaTarget[] => {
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
    const windowed = personaWindowOf({
      groups,
      recordings,
      writing,
      written,
    });
    if (
      [
        windowed.groups,
        windowed.recordings,
        windowed.writing,
        windowed.written,
      ].some((list) => list.length > 0)
    ) {
      keep(ref);
      // Everything, when it fits one call (it does today); else one sample across the years of all of it.
      const { days, heard, shown } = personaShownOf(
        { ...windowed, ref },
        direct.get(ref) ?? [],
        ref === OWNER ? OWNER : people.nameOf(ref),
        room
      );
      return [{ days, heard, ref, refs, shown }];
    }
    forget(ref);
    return [];
  });
  return { failed: [], targets };
}
