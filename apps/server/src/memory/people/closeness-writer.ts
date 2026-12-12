import type { SourceName } from "../../core/source-name";
import type { SourceEvent } from "../../records/source";
import { withCaughtUpStore } from "../../sources/voice-server/voice-store";
import { meContext } from "../runs/model-context";
import { begin, chunks, inBatches, readsOf } from "../runs/run";
import { localDate } from "../time/zone-store";
import { isAnsweredCall } from "../units/call-line";
import type { PeriodDeps } from "../units/changed-periods";
import {
  monthOf,
  readChangedPeriods,
  readChatMonths,
  readChatPersons,
  readPeriodEvents,
} from "../units/changed-periods";
import { prepareChangedPeriods } from "../units/period-writer";
import { kindOf, listening, safely } from "../units/sources";
import type { Days } from "./closeness";
import {
  bucket,
  closenessTally,
  dayOf,
  dueFor,
  MEMORY_CLOSENESS_PROMPT,
  parseLevels,
  readWaiting,
  voiceDays,
  windowStartOf,
} from "./closeness";
import { readCloseness } from "./inferred-people";
import { readPeople } from "./read-people";
import { recordCloseness } from "./record-closeness";

// The night's closeness step (`closeness.ts` reads the levels): each chat's day cells kept in `period-cursors.sqlite`
// through the changed-periods cursor, then the fast model's levels appended to memory/closeness.jsonl.

const PER_CALL = 40;

interface CellRow {
  chat: string;
  day: string;
  got: number;
  sent: number;
  source: string;
  voice: number;
}

/** Each chat's days in `events` as closeness counts them (per chat: what the night sums by person): messages each way, an answered call. */
function closenessCellsOf(events: SourceEvent[]) {
  const cells = new Map<string, CellRow>();
  for (const e of events) {
    if (e.phoneCall && !isAnsweredCall(e)) {
      continue;
    }
    const day = localDate(e.at);
    const key = `${e.source}|${e.chat}|${day}`;
    const c = cells.get(key) ?? {
      chat: e.chat,
      day,
      got: 0,
      sent: 0,
      source: e.source,
      voice: 0,
    };
    cells.set(key, c);
    if (e.phoneCall) {
      c.voice = 1;
    } else if (e.fromMe) {
      c.sent += 1;
    } else {
      c.got += 1;
    }
  }
  return cells.values();
}

/**
 * Each person's days of the YEARS years before `today`, through the changed-periods cursor: each chat's day cells are
 * kept in `period-cursors.sqlite` (`closeness_days`) and counted again only for the months that moved (every month of
 * the window on a cold cursor); then the window's cells are summed by today's person of each chat (`readChatPersons`).
 * Reads no source on an unchanged night; `commit` once the night is done with them. `unread`: sources that failed.
 */
export function readClosenessDays(
  resolve: (s: string) => string | null,
  today: string,
  deps?: PeriodDeps
) {
  const prepared = prepareChangedPeriods("closeness", {}, deps);
  const periods = readChangedPeriods("closeness", prepared);
  const { db } = periods;
  const from = windowStartOf(today);
  const unread = [...periods.failed];
  const floor = from.slice(0, 7);
  const months = periods.cold
    ? [...new Set([...readChatMonths(db).values()].flat())]
    : [...periods.months];
  const moved = months.filter((m) => m >= floor);
  const read =
    unread.length === 0 && moved.length > 0
      ? readPeriodEvents(moved, deps)
      : { events: [], failed: [] };
  unread.push(...read.failed);
  if (unread.length === 0) {
    const isMoved = new Set(moved);
    const put = db.query(
      "insert or replace into closeness_days values (?, ?, ?, ?, ?, ?)"
    );
    db.transaction(() => {
      if (periods.cold) {
        db.run("delete from closeness_days");
      }
      for (const m of moved) {
        db.run("delete from closeness_days where day >= ? and day < ?", [
          `${m}-01`,
          `${m}-32`,
        ]);
      }
      db.run("delete from closeness_days where day < ?", [from]);
      for (const c of closenessCellsOf(
        read.events.filter((e) => isMoved.has(monthOf(e.at)))
      )) {
        put.run(c.source, c.chat, c.day, c.sent, c.got, c.voice);
      }
    }).immediate();
  }
  const persons = readChatPersons(db, resolve);
  const days: Days = new Map();
  for (const c of db
    .query<CellRow, [string]>("select * from closeness_days where day >= ?")
    .all(from)) {
    const who = persons.get(`${c.source}|${c.chat}`);
    if (!who) {
      continue;
    }
    const d = dayOf(days, who, c.day);
    d.voice ||= c.voice === 1;
    const side = d[kindOf(c.source as SourceName) === "mail" ? "mail" : "chat"];
    side.sent += c.sent;
    side.got += c.got;
  }
  return { commit: () => prepared.commit(periods.top), days, unread };
}

/**
 * The nightly step: counts every person's days over the last YEARS years from the chats (`readClosenessDays`) and his
 * recordings, then asks
 * the fast model about those whose counts moved since their last judgment (or never judged, or under an older prompt).
 */
export async function closeness(deps?: PeriodDeps) {
  const step = await begin("closeness", "fast", {
    prompt: MEMORY_CLOSENESS_PROMPT,
  });
  const people = await readPeople();
  const { names, resolve, truth } = people;
  const today = localDate(step.now.toISOString());
  const since = new Date(`${windowStartOf(today)}T00:00:00Z`);
  // A source that could not be read would make everyone in it look distant: no one is judged this night, the levels
  // stand as they were (the night goes on; `unread` and the log say which source).
  const { commit, days, unread } = readClosenessDays(resolve, today, deps);
  if (listening()) {
    await safely(
      "voice",
      () =>
        withCaughtUpStore((store) => {
          voiceDays(store, resolve, since, days);
          return [];
        }),
      unread
    );
  }
  const waiting = await readWaiting(people);
  const judged = readCloseness();
  // Everyone waiting is judged, even with nothing counted (a relation alone can say close family).
  for (const ref of waiting) {
    if (!days.has(ref)) {
      days.set(ref, new Map());
    }
  }
  // An organization is never judged: it is no one to be close to.
  const tallies = [...days]
    .filter(([ref]) => !people.isOrganization(ref))
    .map(([ref, of]) => ({ ref, t: closenessTally(of, today) }));
  const due = dueFor(tallies, judged, waiting);
  const ctx = {
    at: step.now.toISOString(),
    madeBy: step.madeBy(MEMORY_CLOSENESS_PROMPT),
  };
  let written = 0;
  let invalid = 0;
  if (unread.length === 0) {
    // The cells are stored: the next night reads only what moves after this one.
    commit();
    await inBatches(chunks(due, PER_CALL), step, (batch, dir) =>
      step.attempt(async () => {
        const json = await step.ask({
          context: meContext(truth),
          dir,
          input: {
            people: batch.map(({ ref, t }) => ({
              name: names.get(ref) ?? ref,
              person: ref,
              relation: people.relationOf(ref) ?? "",
              ...t,
            })),
            today,
          },
          prompt: MEMORY_CLOSENESS_PROMPT,
          reads: readsOf(
            batch.map(({ ref }) => ({ source: "memory", unit: ref }))
          ),
        });
        const checked = parseLevels(
          json,
          new Map(batch.map(({ ref, t }) => [ref, bucket(t)])),
          ctx
        );
        // Written as each call ends: a stopped run resumes from them.
        recordCloseness(checked.rows);
        written += checked.rows.length;
        invalid += checked.invalid;
      })
    );
  }
  return step.end({
    due: due.length,
    invalid,
    judged: written,
    people: tallies.length,
    unread,
  });
}
