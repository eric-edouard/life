import { join } from "node:path";

import { z } from "zod";

import { hasAddOn } from "../core/add-ons";
import { DAY, daysBefore } from "../core/clock";
import { readJson } from "../core/files";
import {
  deletionsNow,
  refuseIfDeletedSince,
} from "../memory/corrections/corrections";
import { isHiddenUntilRedone } from "../memory/corrections/deletions";
import { OWNER } from "../memory/identity/read-truth";
import { readVoiceUnitsForPeople } from "../memory/index/memory-reads";
import { pagedNow, YEARS } from "../memory/people/closeness";
import { readPeopleStamp } from "../memory/people/people-stamp";
import { readPeople } from "../memory/people/read-people";
import { meContext } from "../memory/runs/model-context";
import {
  begin,
  derivedRecordWriter,
  inBatches,
  inputsOf,
  isDue,
  readsOf,
} from "../memory/runs/run";
import { MEMORY, pagePath } from "../memory/store/memory-paths";
import { localDate } from "../memory/time/zone-store";
import type { PeriodDeps } from "../memory/units/changed-periods";
import {
  personChatsOf,
  readChangedPeriods,
  readChatMonths,
  readChatPersons,
  readChatSenders,
} from "../memory/units/changed-periods";
import { prepareChangedPeriods } from "../memory/units/period-writer";
import {
  earliestOf,
  readySources,
  safely,
  tables,
} from "../memory/units/sources";
import { clip } from "../memory/units/units";
import { callCharsOf } from "../models/llm";
import { readOwnerName } from "../models/prompt-parts";
import type { FoundQuote } from "../records/fields";
import { storedRecordOf } from "../records/fields";
import type { PersonaLine } from "../records/persona";
import { GIST_MAX, Persona } from "../records/persona";
import {
  buildPersonaTargets,
  dayInput,
  monthsByChatOf,
  personaLines,
  personaRecordingsOf,
  readSpoken,
} from "./persona-sampling";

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
  const floor = new Date(
    `${daysBefore(localDate(now.toISOString()), YEARS * 366)}T00:00:00.000Z`
  );
  const floorByName = new Map<string, Date>(
    readySources()
      .filter((s) => s.kind === "own_writing")
      .map((s) => [s.name, new Date(earliestOf(s) ?? floor)] as const)
  );
  return (
    await Promise.all(
      Object.entries(tables().OWN_WRITING).map(([name, read]) =>
        safely(name, () => read(floorByName.get(name) ?? floor), unread)
      )
    )
  ).flat();
}

interface StoredPersonaInput {
  heard: string;
  inputs: string;
  ref: string;
}

const selectRedoRefs = (opts: {
  eligible: string[];
  existing: Map<string, Persona | null>;
  forget: (ref: string) => void;
  heardOf: (ref: string) => string;
  isFresh: boolean;
  isMoved: (ref: string) => boolean;
  keepPaths: Set<string>;
  now: Date;
  paged: Set<string>;
  stored: Map<string, StoredPersonaInput>;
}): string[] => {
  const {
    eligible,
    existing,
    forget,
    heardOf,
    isFresh,
    isMoved,
    keepPaths,
    now,
    paged,
    stored,
  } = opts;
  const redo = eligible.filter((ref) => {
    const row = stored.get(ref);
    const isStill =
      ref !== OWNER &&
      isFresh &&
      row !== undefined &&
      row.heard === heardOf(ref) &&
      !isMoved(ref) &&
      !isDue(existing.get(ref) ?? null, row.inputs, now, REBUILD_AFTER);
    if (isStill) {
      keepPaths.add(personaPath(ref));
    }
    return !isStill;
  });
  // addons-persona-moved-while-waiting: the commit below moves the cursor past everyone's changes, so a person not
  // read now whose chats moved (or any, on a stale stamp) loses their stored inputs and is read whole once eligible.
  for (const ref of paged) {
    if (!redo.includes(ref) && (!isFresh || isMoved(ref))) {
      forget(ref);
    }
  }
  return redo;
};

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
  const prepared = prepareChangedPeriods("personas", {}, deps);
  const periods = readChangedPeriods("personas", prepared);
  const unread = [...periods.failed];
  if (unread.length > 0) {
    return step.end({ unread, written: 0 });
  }
  const was = PersonaCursor.safeParse(periods.state).data;
  let ownerReadAt: string | undefined = was?.ownerReadAt;
  // addons-persona-owner-weekly: his unchanged persona stays old; read whole within the week, he is not read again.
  // An absent or hidden persona of his is rebuilt now, whenever he was last read.
  const isOwnerRead =
    Boolean(existing.get(OWNER)) &&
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
      .query<StoredPersonaInput, []>("select * from persona_inputs")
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
  const forgetQuery = db.query("delete from persona_inputs where ref = ?");
  const forget = (ref: string) => {
    forgetQuery.run(ref);
  };
  const redo = selectRedoRefs({
    eligible,
    existing,
    forget,
    heardOf,
    isFresh,
    isMoved,
    keepPaths,
    now: step.now,
    paged,
    stored,
  });
  const monthsByChat = monthsByChatOf(
    redo,
    refsOf,
    chatsOf,
    readChatMonths(db)
  );
  const named = (ref: string) => (ref === OWNER ? "me" : people.nameOf(ref));
  const room = callCharsOf(step.llm);
  const built = buildPersonaTargets({
    deps,
    forget,
    keep: (ref) => {
      keepPaths.add(personaPath(ref));
    },
    monthsByChat,
    named,
    own,
    people,
    persons,
    redo,
    refsOf,
    room,
    units,
  });
  if (built.failed.length > 0) {
    return step.end({ unread: built.failed, written: 0 });
  }
  await inBatches(built.targets, step, (t, dir) =>
    step.attempt(
      async () => {
        const { days, heard, shown } = t;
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
        refuseIfDeletedSince(step.now);
        await writer.write(personaPath(t.ref), persona);
      },
      { page: t.ref }
    )
  );
  // A persona whose person lost their page, or with whom nothing was written or said, goes.
  const counts = await writer.prune(PERSONAS, keepPaths);
  prepared.commit(periods.top, { ownerReadAt, stamp });
  return step.end({ ...counts, personas: keepPaths.size });
}
