import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";

import { z } from "zod";

import { addOnOf, hasAddOn } from "../core/add-ons";
import { clipWords } from "../core/clip-words";
import { clock } from "../core/clock";
import { readJson } from "../core/files";
import { newestWithin, packed } from "../core/lists";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { OWNER_DATA_DIR } from "../core/paths";
import type { SourceName } from "../core/source-name";
import {
  deletionsNow,
  refuseIfDeletedSince,
} from "../memory/corrections/corrections";
import type { Deletions } from "../memory/corrections/deletions";
import { isHiddenUntilRedone } from "../memory/corrections/deletions";
import { heardPersonOf, pagedNow } from "../memory/people/closeness";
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
import type { Step } from "../memory/runs/run";
import { begin, inBatches, inputsOf, readsOf } from "../memory/runs/run";
import {
  CORRECTIONS,
  MEMORY,
  READ_REPLIES,
} from "../memory/store/memory-paths";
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
import { foundQuotes } from "../memory/units/quote-check";
import { clip, dayUnitId } from "../memory/units/units";
import { callCharsOf } from "../models/llm";
import { IN_PERSON } from "../models/prompt-parts";
import { QUOTE_CHARS } from "../records/fields";
import type { HistoryMonth } from "../records/history";
import { History, HistoryPart } from "../records/history";
import type { SourceEvent } from "../records/source";

// A history (docs/glossary.md): a person's past months with him, each summarised once from their one-to-one chats and
// mail threads (`directChats`, the stream the exchange counts count), and the story of the years. The present month
// is the situation's; a month is read again only when what it was shown changes (a late backup, a late mail). Stored
// in memory/histories/ (model output is expensive); what is pending is derived each night from the stored `inputs`.
// Off until the `histories` add-on, whose `from` names the month to start from.

const MONTH_PROMPT = "memory-history-month.v1";
const STORY_PROMPT = "memory-history-story.v2";
/**
 * A month's words in the story's input: its parts joined reached 2,298 words (prompts audit, 5 Dec 2026). ponytail: a
 * month of 4 parts loses its tail; fold its parts into one only if a story misses it.
 */
const MONTH_IN_STORY_WORDS = 300;
/** The story's words, as its prompt caps them (12 of 47 ran over on 5 Dec 2026). */
const STORY_WORDS_MAX = 600;
/** The most month calls one night makes: a first build of many years takes several nights, newest months first. */
const NIGHT_CALLS = 200;
/** What a call's reply is allowed, in tokens, for the count shown before a run. */
const REPLY_TOKENS = 600;

/** One call of a month: what the model is shown, its call parts, and the messages its quotes are looked for in. */
interface Call {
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
  calls: Call[];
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
  inPerson: InPerson[] = []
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
        shows: batch.flatMap((x): Call["shows"] =>
          "summary" in x
            ? [{ source: "memory" as const, unit: x.ref }]
            : x.exchange.map((e) => ({ source: e.source, unit: dayUnitId(e) }))
        ),
      }));
      return [
        {
          calls,
          inputs: inputsOf(
            MONTH_PROMPT,
            calls.map((c) => c.input)
          ),
          month,
        },
      ];
    });
}

/**
 * The months and the story a deletion did not touch: one it was shown words of before it shows again only once redone
 * (dropped here, it is due: a missing month or story is asked again).
 */
function hiddenUntilRedone(ref: string, history: History) {
  const d = deletionsNow();
  const months = history.months.filter(
    (m) => !isHiddenUntilRedone(historyShownKeyOf(ref, m.month), m.built, d)
  );
  const story =
    history.story && !isStoryHidden(ref, history.story, d)
      ? history.story
      : null;
  return { ...history, months, story };
}

/** Whether a story was told from words he deleted since: it is told from every month through its last year, whose keys a deletion records. */
const isStoryHidden = (
  ref: string,
  story: { built: string; through: string },
  d: Deletions
) => {
  const prefix = historyShownKeyOf(ref, "");
  return [...d.hidden.keys()].some(
    (key) =>
      key.startsWith(prefix) &&
      key.slice(prefix.length, prefix.length + story.through.length) <=
        story.through &&
      isHiddenUntilRedone(key, story.built, d)
  );
};

/** Each person's past months with him, summarised once, and their story, one file per person. */
export const HISTORIES = join(MEMORY, "histories");
/** A history month's key in a deletion's `shown`; its story rests on it (`isStoryHidden`). */
export const historyShownKeyOf = (ref: string, month: string) =>
  `history:${ref}:${month}`;
export const historyPath = (ref: string) =>
  join(HISTORIES, `${ref.slice("person:".length)}.json`);

/** Whether their story stands now: `histories` is on, a story is written, and it was not shown words he deleted since. */
export const hasStoryNow = (ref: string) => {
  if (!hasAddOn("histories")) {
    return false;
  }
  const story = readJson<{ story?: { built: string; through: string } | null }>(
    historyPath(ref)
  )?.story;
  return (
    story !== null &&
    story !== undefined &&
    !isStoryHidden(ref, story, deletionsNow())
  );
};

/** Their story's text, for the situation call to read (shown, never in its digest); none while the add-on is off. */
export const readStoryText = (ref: string) =>
  hasAddOn("histories") ? readHistory(ref).story?.text : undefined;

/**
 * Someone's history: an empty one when there is no file; a file in a shape this code does not know (a month written by
 * a newer version, a damaged file) is an error naming the file and the month, never an empty history: the next write
 * would drop every stored month.
 */
export function readHistory(ref: string): History {
  const path = historyPath(ref);
  if (!existsSync(path)) {
    return { months: [], schemaVersion: 1, story: null };
  }
  const raw = readJson<{ months?: { month?: unknown }[] }>(path);
  const parsed = History.safeParse(raw);
  if (parsed.success) {
    return hiddenUntilRedone(ref, parsed.data);
  }
  const at = parsed.error.issues[0]?.path;
  const month =
    at?.[0] === "months" ? raw?.months?.[Number(at[1])]?.month : undefined;
  throw new Error(
    `the history ${relative(OWNER_DATA_DIR, path)} is in a shape this version does not know${month ? ` (month ${String(month)})` : ""}`
  );
}

/** One person's months still to read, stale months to drop, and whether the night's cap left some of them for a later night. */
interface PersonWork {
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

export type HistoryWork = Awaited<ReturnType<typeof readHistoryWork>>;

/**
 * What the histories have to read: for whoever has a page, the closed months from `from` on whose stored `inputs`
 * differ from what would be shown now, the newest months first across everyone, up to `NIGHT_CALLS` calls. Through
 * the changed-periods cursor (`memory/units/changed-periods.ts`): nothing moved (no cell, summary, correction, page,
 * name or closed month) gives the months the last run left, reading no source; else each (person, month)'s digest is
 * folded from the stored cells (the month's and the next one's, which an exchange may run into) and its conversations
 * in person, and only a month whose digest moved is read again from its sources. Null when the add-on is off (unless
 * `estimate` is true with an explicit `from`, so `histories --from YYYY-MM` can estimate before turning it on: then on
 * a copy of the cursor store, nothing kept) or when a source failed. `commit`, once the months are written.
 */
export async function readHistoryWork(
  people: People,
  o: {
    estimate?: boolean;
    from?: string;
    refuseWhenOff?: boolean;
    today: string;
  },
  readSummaries: () => Promise<HeldSummary[]> = currentSummaries,
  deps?: PeriodDeps
) {
  const history = addOnOf("histories");
  const from = o.from ?? history?.from;
  if (!(history || (o.estimate && from))) {
    if (o.refuseWhenOff) {
      throw new Error("the `histories` add-on is off");
    }
    return null;
  }
  if (!from) {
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
        MONTH_PROMPT,
        STORY_PROMPT,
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
      people,
      readSummaries,
      today: o.today,
    };
    const found =
      isUnchanged && was
        ? {
            dropped: new Map(Object.entries(was.dropped ?? {})),
            stories: new Set(was.stories),
            waiting: was.waiting,
          }
        : await readMovedMonths(ctx, paged, { closed, from });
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
    if (!(await buildMonthCalls(ctx, shown))) {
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

/** What reading months takes: the cursor store, the sources, the people, and the months built so far (by `ref|month`). */
interface MonthsCtx {
  built: Map<string, MonthCalls>;
  db: Database;
  deps: PeriodDeps | undefined;
  inPerson?: Map<string, InPerson[]>;
  people: People;
  readSummaries: () => Promise<HeldSummary[]>;
  today: string;
}

/** Builds the calls of the months `wanted` not built yet, from one read of their periods; false when a source failed. */
async function buildMonthCalls(
  ctx: MonthsCtx,
  wanted: { month: string; ref: string }[]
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
  ctx.inPerson ??= inPersonOf(await ctx.readSummaries(), ctx.people);
  const direct = directChatsBy(read.events, persons);
  for (const { month, ref } of missing) {
    const got = monthCallsOf(
      direct.get(ref) ?? [],
      ctx.people.nameOf(ref),
      { from: month, today: ctx.today },
      ctx.inPerson.get(ref) ?? []
    ).find((m) => m.month === month);
    if (got) {
      ctx.built.set(`${ref}|${month}`, got);
    }
  }
  return true;
}

/**
 * Something moved: the months whose digest moved are read again and their inputs stored (`history_months`), then every
 * paged person's closed months whose stored inputs differ from their history's are waiting, and anyone may owe a story.
 */
async function readMovedMonths(
  ctx: MonthsCtx,
  paged: string[],
  o: { closed: string; from: string }
) {
  ctx.inPerson = inPersonOf(await ctx.readSummaries(), ctx.people);
  const dirty = monthsMoved(ctx.db, ctx.people, paged, ctx.inPerson, o);
  if (!(await buildMonthCalls(ctx, dirty))) {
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
      return [{ ref, stored: readHistory(ref) }];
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

const readMonthRows = (db: Database, ref: string) =>
  db
    .query<MonthRow, [string]>("select * from history_months where ref = ?")
    .all(ref);

/** Each conversation in person under everyone heard in it (`heardPersonOf`). */
function inPersonOf(summaries: HeldSummary[], people: People) {
  const out = new Map<string, InPerson[]>();
  for (const h of summaries) {
    const refs = new Set(
      h.speakers.map((v) => heardPersonOf(people.resolve, v.id, v.name))
    );
    for (const ref of refs) {
      if (ref) {
        out.set(ref, [...(out.get(ref) ?? []), h]);
      }
    }
  }
  return out;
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

/** Quotation marks: a summary holding any would carry words no check has seen. */
const QUOTE_MARKS = /["“”«»]/;

const Reply = z.object({
  quotes: z.array(z.string()).default([]),
  summary: z.string().trim().min(1),
});

/**
 * A month call's reply as its part: the summary, and only the quotes found in a message it was shown (`foundQuotes`),
 * each with its time and writer. A summary holding quotation marks is a failed call (its words would be unchecked); a
 * part with no quote is kept (a month of short messages has nothing long enough to find).
 */
export function partOf(reply: unknown, quotable: SourceEvent[]): HistoryPart {
  const r = Reply.parse(reply);
  if (QUOTE_MARKS.test(r.summary)) {
    throw new Error("quotation marks in a month's summary");
  }
  return HistoryPart.parse({
    quotes: foundQuotes(r.quotes, quotable)
      .slice(0, 4)
      .map((q) => ({
        at: q.message.at,
        text: clip(q.text, QUOTE_CHARS),
        writer: q.message.fromMe ? "owner" : "them",
      })),
    summary: r.summary,
  });
}

/** A history with one month read again: the month replaced whole, the months kept oldest first. */
export const withMonth = (history: History, month: HistoryMonth): History => ({
  ...history,
  months: [
    ...history.months.filter((m) => m.month !== month.month),
    month,
  ].toSorted((a, b) => a.month.localeCompare(b.month)),
});

const write = (ref: string, history: History) =>
  Bun.write(
    historyPath(ref),
    `${JSON.stringify(History.parse(history), null, 1)}\n`
  );

/**
 * What the story call is shown: the months through `through`, each as its parts' summaries. `through` is the year of the
 * newest month, at most the last closed year: the clock moving alone changes nothing; a story is retold only when a
 * month it does not hold exists.
 */
export function storyInputOf(history: History, name: string, today: string) {
  const newest = history.months.reduce(
    (a, m) => (m.month > a ? m.month : a),
    ""
  );
  const through = [newest.slice(0, 4), String(Number(today.slice(0, 4)) - 1)]
    .toSorted()
    .at(0) as string;
  return {
    months: history.months
      .filter((m) => m.month.slice(0, 4) <= through)
      .map((m) => ({
        month: m.month,
        summary: clipWords(
          m.parts.map((p) => p.summary).join(" "),
          MONTH_IN_STORY_WORDS
        ),
      })),
    through,
    with: name,
  };
}

/** Whether a story is to be told: its months changed since the last one, there are some, and none of the person's months still waits. */
export const isStoryDue = (
  history: History,
  now: { inputs: string; months: number },
  isWhole: boolean
) => isWhole && now.months > 0 && history.story?.inputs !== now.inputs;

/**
 * The story of the years, built when its months changed (a year closed, or an old month was read again) and never
 * while some of the person's months still wait: it would be told from half a history.
 * ponytail: no year level; months that do not fit one call leave no story (logged), a year's summary when one does.
 */
async function tellStory(
  step: Step,
  t: PersonWork,
  today: string,
  dir: string
) {
  const readAt = clock();
  const history = readHistory(t.ref);
  const input = storyInputOf(history, t.name, today);
  const inputs = inputsOf(STORY_PROMPT, input);
  if (
    !isStoryDue(history, { inputs, months: input.months.length }, t.isWhole)
  ) {
    return false;
  }
  if (JSON.stringify(input).length > callCharsOf(step.llm)) {
    step.error("the months do not fit one story call", { page: t.ref });
    return false;
  }
  const reply = await step.ask({
    dir,
    input,
    prompt: STORY_PROMPT,
    reads: readsOf(
      input.months.map((m) => ({
        source: "memory",
        unit: `${t.ref}:${m.month}`,
      }))
    ),
  });
  const text = z
    .string()
    .trim()
    .min(1)
    .parse((reply as { story?: unknown } | null)?.story);
  // The months it read hold no checked quote: words in quotation marks would be made up.
  if (QUOTE_MARKS.test(text)) {
    throw new Error("quotation marks in a story");
  }
  refuseIfDeletedSince(readAt);
  await write(t.ref, {
    ...readHistory(t.ref),
    story: {
      built: step.now.toISOString(),
      inputs,
      madeBy: step.madeBy(STORY_PROMPT),
      text: clipWords(text, STORY_WORDS_MAX),
      through: input.through,
    },
  });
  return true;
}

/**
 * Reads the pending months (`readHistoryWork`), a few people at a time, each person's months in order: a month is
 * written when every one of its calls gave a part, else its last version stands and the next night reads it again.
 * Then each person's story. A failure costs its month only, never the night. Then the cursor (`commit`).
 */
export async function histories(pending: NonNullable<HistoryWork>) {
  if (!hasAddOn("histories")) {
    return { failed: 0, months: 0, stories: 0 };
  }
  const step = await begin("history", "main", { prompt: MONTH_PROMPT });
  let months = 0;
  let stories = 0;
  const unread: { month: string; ref: string }[] = [];
  const owed: string[] = [];
  await inBatches(pending.work, step, async (t, dir) => {
    if (t.dropMonths.length > 0) {
      const drop = new Set(t.dropMonths);
      const current = readHistory(t.ref);
      const kept = current.months.filter((m) => !drop.has(m.month));
      if (kept.length !== current.months.length) {
        refuseIfDeletedSince(pending.readAt);
        const next = { ...current, months: kept };
        const hasStoryMonths =
          storyInputOf(next, t.name, pending.today).months.length > 0;
        await write(t.ref, {
          ...next,
          story: hasStoryMonths ? current.story : null,
        });
      }
    }
    let isRead = true;
    for (const m of t.months) {
      const done = await step.attempt(
        async () => {
          const parts: HistoryPart[] = [];
          for (const [i, call] of m.calls.entries()) {
            // Read early in the night: nothing deleted since is asked about either.
            refuseIfDeletedSince(pending.readAt);
            const reply = await step.ask({
              callParts: call.callParts,
              dir: join(dir, `${m.month}-${i + 1}`),
              input: call.input,
              prompt: MONTH_PROMPT,
              reads: readsOf(call.shows),
            });
            parts.push(partOf(reply, call.quotable));
          }
          refuseIfDeletedSince(pending.readAt);
          await write(
            t.ref,
            withMonth(readHistory(t.ref), {
              built: step.now.toISOString(),
              inputs: m.inputs,
              madeBy: step.madeBy(MONTH_PROMPT, [
                ...new Set(m.calls.flatMap((c) => c.callParts)),
              ]),
              month: m.month,
              parts,
            })
          );
          months += 1;
          return true;
        },
        { month: m.month, page: t.ref }
      );
      if (!done) {
        unread.push({ month: m.month, ref: t.ref });
      }
      isRead &&= !!done;
    }
    // A month that failed tonight still waits: no story from half a history.
    const isWhole = t.isWhole && isRead;
    const told = await step.attempt(
      () =>
        tellStory(step, { ...t, isWhole }, pending.today, join(dir, "story")),
      { page: t.ref }
    );
    stories += told ? 1 : 0;
    // A story owed: its months still wait, or its call failed.
    if (!isWhole || told === undefined) {
      owed.push(t.ref);
    }
  });
  // The cursor moves once the months are written: a stopped run reads the same periods again.
  pending.commit(unread, owed);
  return step.end({ months, stories });
}
