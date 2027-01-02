import type { Database } from "bun:sqlite";

import { z } from "zod";

import { addOnOf } from "../core/add-ons";
import { clock } from "../core/clock";
import { newestWithin, packed } from "../core/lists";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { SourceName } from "../core/source-name";
import { pagedNow } from "../memory/people/closeness";
import type { HeldSummary } from "../memory/people/conversation-summaries";
import { currentSummaries } from "../memory/people/conversation-summaries";
import type { People } from "../memory/people/read-people";
import {
  EXCHANGE_BATCH_CHARS,
  batchLines,
  charsOf,
  exchangesOf,
  readPeopleStamp,
} from "../memory/people/read-people";
import { inputsOf } from "../memory/runs/run";
import { CORRECTIONS, READ_REPLIES } from "../memory/store/memory-paths";
import { localDate, time } from "../memory/time/zone-store";
import type { PeriodDeps } from "../memory/units/changed-periods";
import {
  directChatsBy,
  monthOf,
  personChatMonthsOf,
  readChangedPeriods,
  readChatPersons,
  readPeriodEventsForChats,
  readPersonMonthTokens,
} from "../memory/units/changed-periods";
import {
  dropDryCopy,
  prepareChangedPeriods,
} from "../memory/units/period-writer";
import { dayUnitId } from "../memory/units/units";
import { IN_PERSON } from "../models/prompt-parts";
import type { History } from "../records/history";
import type { SourceEvent } from "../records/source";

// Planning and period-cursor diffing for `histories.ts`: builds closed month calls, detects moved digests, and picks the night's batch.

/** The most month calls one night makes: a first build of many years takes several nights, newest months first. */
const NIGHT_CALLS = 200;
/** What a call's reply is allowed, in tokens, for the count shown before a run. */
const REPLY_TOKENS = 600;

/** One call of a month: what the model is shown, its call parts, and the messages its quotes are looked for in. */
export interface HistoryCall {
  callParts: string[];
  input: {
    lines: string[];
    month: string;
    part: number;
    parts: number;
    with: string;
  };
  quotable: SourceEvent[];
  /** The units the call is shown, as `readsOf` counts them (a source name or `"memory"`). */
  shows: { source: SourceName; unit: string }[];
}
/** A conversation he had in person with the person, as its summary shows it (`currentSummaries`). */
type InPerson = Pick<HeldSummary, "at" | "ref" | "summary">;
/** What a month reads, in time order: an exchange of their messages, or a conversation in person. */
type MonthItem =
  | { at: string; exchange: SourceEvent[] }
  | { at: string; ref: string; summary: string };

/** A batch of a month's items as the lines a call is shown: the exchanges numbered as `batchLines` numbers them, each conversation in person under its own heading. */
function itemLines(batch: MonthItem[], who: (e: SourceEvent) => string) {
  let n = 0;
  return batch.flatMap((item) => {
    if ("summary" in item) {
      return [
        `## In person · ${localDate(item.at)} ${time(item.at)}`,
        item.summary,
      ];
    }
    const { lines } = batchLines([item.exchange], who, n);
    n += item.exchange.length;
    return lines;
  });
}

/** A closed month between him and one person, as the calls that read it. */
export interface MonthCalls {
  calls: HistoryCall[];
  inputs: string;
  month: string;
}

/**
 * A person's one-to-one messages and conversations in person as the closed months to read, oldest first, each month's
 * in time order: each exchange in the local month it starts in (`localDate`, the zone he was in), months before `from`
 * and the month of `today` left out. A month with nothing a model could read (calls only) is no month: the exchange
 * counts already show its calls. A month with no conversation in person is shown exactly as before they were read, so
 * its stored reading stands.
 */
export function monthCallsOf(
  stream: SourceEvent[],
  name: string,
  o: { from: string; today: string },
  inPerson: InPerson[] = [],
  monthPrompt = "memory-history-month.v1"
): MonthCalls[] {
  const items: MonthItem[] = [
    ...exchangesOf(stream).map((x) => ({ at: x[0]?.at ?? "", exchange: x })),
    ...inPerson.map((h) => ({ at: h.at, ref: h.ref, summary: h.summary })),
  ].toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const byMonth = Map.groupBy(items, (x) => monthOf(x.at));
  const who = (e: SourceEvent) => (e.fromMe ? "me" : name);
  return [...byMonth]
    .filter(([month]) => month >= o.from && month < o.today.slice(0, 7))
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([month, all]) => {
      const isRead = all.some(
        (x) =>
          "summary" in x || x.exchange.some((e: SourceEvent) => !e.phoneCall)
      );
      if (!isRead) {
        return [];
      }
      // The month's items, packed into what one call reads.
      const batches = packed(all, EXCHANGE_BATCH_CHARS, (x) =>
        "summary" in x ? x.summary.length : charsOf(x.exchange)
      );
      const calls = batches.map((batch, i) => ({
        callParts: batch.some((x) => "summary" in x) ? [IN_PERSON] : [],
        input: {
          lines: itemLines(batch, who),
          month,
          part: i + 1,
          parts: batches.length,
          with: name,
        },
        quotable: batch.flatMap((x) =>
          "exchange" in x ? x.exchange.filter((e) => !e.phoneCall) : []
        ),
        shows: batch.flatMap((x): HistoryCall["shows"] =>
          "summary" in x
            ? [{ source: "memory" as const, unit: x.ref }]
            : x.exchange.map((e) => ({ source: e.source, unit: dayUnitId(e) }))
        ),
      }));
      return [
        {
          calls,
          inputs: inputsOf(
            monthPrompt,
            calls.map((c) => c.input)
          ),
          month,
        },
      ];
    });
}

/** One person's months still to read, stale months to drop, and whether the night's cap left some of them for a later night. */
export interface PersonWork {
  dropMonths: string[];
  isWhole: boolean;
  months: MonthCalls[];
  name: string;
  ref: string;
}

/** What the histories stored with their last run: what it was built over, the months its cap or a failure left, and whose story is still owed. */
const HistoryState = z.object({
  dropped: z.record(z.string(), z.array(z.string())).optional(),
  stamp: z.string(),
  stories: z.array(z.string()),
  waiting: z.array(z.object({ month: z.string(), ref: z.string() })),
});
type HistoryState = z.infer<typeof HistoryState>;

interface MonthRow {
  calls: number;
  digest: string;
  inputs: string;
  month: string;
  ref: string;
}

/** What reading months takes: the cursor store, the sources, the people, and the months built so far (by `ref|month`). */
interface MonthsCtx {
  built: Map<string, MonthCalls>;
  db: Database;
  deps: PeriodDeps | undefined;
  inPerson?: Map<string, InPerson[]>;
  monthPrompt: string;
  people: People;
  readHistory: (ref: string) => History;
  readSummaries: () => Promise<HeldSummary[]>;
  today: string;
}

const readMonthRows = (db: Database, ref: string) =>
  db
    .query<MonthRow, [string]>("select * from history_months where ref = ?")
    .all(ref);

/** Each conversation in person under everyone heard in it (`heardPersonOf`). */
function inPersonOf(
  summaries: HeldSummary[],
  people: People,
  heardPerson: (
    resolve: People["resolve"],
    id: string | null | undefined,
    name: string | null | undefined
  ) => string | null
) {
  const out = new Map<string, InPerson[]>();
  for (const h of summaries) {
    const refs = new Set(
      h.speakers.map((v) => heardPerson(people.resolve, v.id, v.name))
    );
    for (const ref of refs) {
      if (ref !== null && ref !== "") {
        out.set(ref, [...(out.get(ref) ?? []), h]);
      }
    }
  }
  return out;
}

/** Builds the calls of the months `wanted` not built yet, from one read of their periods; false when a source failed. */
async function buildMonthCalls(
  ctx: MonthsCtx,
  wanted: { month: string; ref: string }[],
  heardPerson: (
    resolve: People["resolve"],
    id: string | null | undefined,
    name: string | null | undefined
  ) => string | null
) {
  const missing = wanted.filter((w) => !ctx.built.has(`${w.ref}|${w.month}`));
  if (missing.length === 0) {
    return true;
  }
  const persons = readChatPersons(ctx.db, ctx.people.resolve);
  const read = readPeriodEventsForChats(
    personChatMonthsOf(
      persons,
      new Set(missing.map((w) => w.ref)),
      missing.map((w) => w.month)
    ),
    ctx.deps
  );
  if (read.failed.length > 0) {
    return false;
  }
  ctx.inPerson ??= inPersonOf(
    await ctx.readSummaries(),
    ctx.people,
    heardPerson
  );
  const direct = directChatsBy(read.events, persons);
  for (const { month, ref } of missing) {
    const got = monthCallsOf(
      direct.get(ref) ?? [],
      ctx.people.nameOf(ref),
      { from: month, today: ctx.today },
      ctx.inPerson.get(ref) ?? [],
      ctx.monthPrompt
    ).find((m) => m.month === month);
    if (got) {
      ctx.built.set(`${ref}|${month}`, got);
    }
  }
  return true;
}

/**
 * The paged people's closed months from `from` whose digest moved since stored: the digest of a (person, month) is its
 * name, its cells (`readPersonMonthTokens`) and its conversations in person. A month whose cells all went moves too
 * (to the empty digest).
 */
function monthsMoved(
  db: Database,
  people: People,
  paged: string[],
  inPerson: Map<string, InPerson[]>,
  o: { closed: string; from: string }
) {
  const tokens = readPersonMonthTokens(db, people.resolve);
  const add = (ref: string, month: string, token: string) => {
    const key = `${ref}|${month}`;
    tokens.set(key, [...(tokens.get(key) ?? []), token]);
  };
  for (const [ref, list] of inPerson) {
    for (const h of list) {
      add(ref, monthOf(h.at), `s|${h.ref}|${h.at}|${h.summary}`);
    }
  }
  return paged.flatMap((ref) => {
    const name = people.nameOf(ref);
    const stored = new Map(readMonthRows(db, ref).map((r) => [r.month, r]));
    const months = new Set([
      ...stored.keys(),
      ...[...tokens.keys()]
        .filter((k) => k.startsWith(`${ref}|`))
        .map((k) => k.slice(ref.length + 1)),
    ]);
    return [...months]
      .filter((m) => m >= o.from && m < o.closed)
      .flatMap((month) => {
        const list = tokens.get(`${ref}|${month}`);
        const digest = list
          ? Bun.hash(`${name}\0${month}\0${list.sort().join("\n")}`).toString(
              16
            )
          : "";
        return stored.get(month)?.digest === digest &&
          stored.get(month) !== undefined
          ? []
          : [{ digest, month, ref }];
      });
  });
}

/**
 * Something moved: the months whose digest moved are read again and their inputs stored (`history_months`), then every
 * paged person's closed months whose stored inputs differ from their history's are waiting, and anyone may owe a story.
 */
async function readMovedMonths(
  ctx: MonthsCtx,
  paged: string[],
  o: { closed: string; from: string },
  heardPerson: (
    resolve: People["resolve"],
    id: string | null | undefined,
    name: string | null | undefined
  ) => string | null
) {
  ctx.inPerson = inPersonOf(await ctx.readSummaries(), ctx.people, heardPerson);
  const dirty = monthsMoved(ctx.db, ctx.people, paged, ctx.inPerson, o);
  if (!(await buildMonthCalls(ctx, dirty, heardPerson))) {
    return null;
  }
  const put = ctx.db.query(
    "insert or replace into history_months values (?, ?, ?, ?, ?)"
  );
  for (const d of dirty) {
    const m = ctx.built.get(`${d.ref}|${d.month}`);
    put.run(d.ref, d.month, d.digest, m?.inputs ?? "", m?.calls.length ?? 0);
  }
  const readable = paged.flatMap((ref) => {
    try {
      return [{ ref, stored: ctx.readHistory(ref) }];
    } catch (e) {
      log("run.error", { ...errorOf(e), step: "memory.history" });
      return [];
    }
  });
  const dropped = new Map<string, string[]>();
  const waiting = readable.flatMap(({ ref, stored }) => {
    const rows = readMonthRows(ctx.db, ref);
    const active = new Set(
      rows
        .filter(
          (r) => r.inputs !== "" && r.month >= o.from && r.month < o.closed
        )
        .map((r) => r.month)
    );
    const stale = stored.months
      .filter(
        (m) => m.month >= o.from && m.month < o.closed && !active.has(m.month)
      )
      .map((m) => m.month);
    if (stale.length > 0) {
      dropped.set(ref, stale);
    }
    const done = new Map(stored.months.map((m) => [m.month, m.inputs]));
    return rows
      .filter(
        (r) =>
          r.inputs !== "" &&
          r.month >= o.from &&
          r.month < o.closed &&
          done.get(r.month) !== r.inputs
      )
      .map((r) => ({ month: r.month, ref }));
  });
  return { dropped, stories: new Set(readable.map((r) => r.ref)), waiting };
}

export async function planHistoryWork(
  people: People,
  o: {
    estimate?: boolean;
    from?: string;
    refuseWhenOff?: boolean;
    today: string;
  },
  config: {
    heardPerson: (
      resolve: People["resolve"],
      id: string | null | undefined,
      name: string | null | undefined
    ) => string | null;
    monthPrompt: string;
    readHistory: (ref: string) => History;
    storyPrompt: string;
  },
  readSummaries: () => Promise<HeldSummary[]> = currentSummaries,
  deps?: PeriodDeps
) {
  const history = addOnOf("histories");
  const from = o.from ?? history?.from;
  const hasFrom = from !== undefined && from !== "";
  if (!(history || (o.estimate === true && hasFrom))) {
    if (o.refuseWhenOff === true) {
      throw new Error("the `histories` add-on is off");
    }
    return null;
  }
  if (!hasFrom) {
    return null;
  }
  const readAt = clock();
  const prepared = prepareChangedPeriods(
    "histories",
    { dry: !history, files: [READ_REPLIES, CORRECTIONS] },
    deps
  );
  const periods = readChangedPeriods("histories", prepared);
  try {
    if (periods.failed.length > 0) {
      return null;
    }
    const { db } = periods;
    const closed = o.today.slice(0, 7);
    const paged = [...(await pagedNow(people))].toSorted();
    const stamp = Bun.hash(
      JSON.stringify([
        from,
        closed,
        config.monthPrompt,
        config.storyPrompt,
        paged.map((ref) => [ref, people.nameOf(ref)]),
        readPeopleStamp(),
      ])
    ).toString(16);
    const was = HistoryState.safeParse(periods.state).data;
    const isUnchanged =
      !periods.cold &&
      periods.months.size === 0 &&
      periods.files.size === 0 &&
      was?.stamp === stamp;
    const ctx: MonthsCtx = {
      built: new Map(),
      db,
      deps,
      monthPrompt: config.monthPrompt,
      people,
      readHistory: config.readHistory,
      readSummaries,
      today: o.today,
    };
    const found =
      was !== undefined && isUnchanged
        ? {
            dropped: new Map(Object.entries(was.dropped ?? {})),
            stories: new Set(was.stories),
            waiting: was.waiting,
          }
        : await readMovedMonths(
            ctx,
            paged,
            { closed, from },
            config.heardPerson
          );
    if (!found) {
      return null;
    }
    const { dropped, stories, waiting } = found;
    const sizeOf = new Map(
      waiting.map((w) => [
        `${w.ref}|${w.month}`,
        readMonthRows(db, w.ref).find((r) => r.month === w.month)?.calls ?? 0,
      ])
    );
    const taken = newestWithin(waiting, NIGHT_CALLS, {
      at: (p) => p.month,
      size: (p) => sizeOf.get(`${p.ref}|${p.month}`) ?? 0,
    });
    const shown = history ? taken : waiting;
    if (!(await buildMonthCalls(ctx, shown, config.heardPerson))) {
      return null;
    }
    const { built } = ctx;
    const took = new Set(taken);
    const left = waiting.filter((p) => !took.has(p));
    const behind = new Set(left.map((p) => p.ref));
    const mine = Map.groupBy(taken, (p) => p.ref);
    const work: PersonWork[] = [
      ...new Set([...mine.keys(), ...dropped.keys(), ...stories]),
    ].map((ref) => ({
      dropMonths: dropped.get(ref) ?? [],
      isWhole: !behind.has(ref),
      months: (mine.get(ref) ?? [])
        .flatMap((p) => built.get(`${p.ref}|${p.month}`) ?? [])
        .toSorted((a, b) => a.month.localeCompare(b.month)),
      name: people.nameOf(ref),
      ref,
    }));
    const calls = shown.flatMap(
      (p) => built.get(`${p.ref}|${p.month}`)?.calls ?? []
    );
    return {
      /** Stores the cursor with the months still waiting (the cap's and the failed ones) and the stories still owed. */
      commit: (unread: { month: string; ref: string }[], owed: string[]) =>
        prepared.commit(periods.top, {
          stamp,
          stories: owed,
          waiting: [...left, ...unread],
        } satisfies HistoryState),
      counts: {
        calls: [...sizeOf.values()].reduce((n, c) => n + c, 0),
        months: waiting.length,
        people: new Set(waiting.map((p) => p.ref)).size,
        // A ceiling: the lines shown, at 3 characters a token, plus a full reply for each call.
        tokens: Math.round(
          calls.reduce((n, c) => n + c.input.lines.join("\n").length, 0) / 3 +
            calls.length * REPLY_TOKENS
        ),
      },
      /** When its months' reading started (`refuseIfDeletedSince`). */
      readAt,
      today: o.today,
      work,
    };
  } finally {
    dropDryCopy(periods);
  }
}
