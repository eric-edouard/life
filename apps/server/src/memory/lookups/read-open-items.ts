import { join } from "node:path";

import { BoundedCache } from "../../core/cached";
import { clock, daysBefore } from "../../core/clock";
import { readChangeStamp } from "../../core/file-stamp";
import type { Call } from "../../core/log";
import { isReviewCall, LOG_DIR, logDays, logEvents } from "../../core/log";
import { ClosenessLevel } from "../../records/closeness-line";
import { goalProjects } from "../../records/owner-text";
import { isOpenMatter } from "../matters/matter-events";
import { visibleMatterBookOf } from "../matters/matter-hidden-sources";
import type { MatterReading, MatterStepNow } from "../matters/matter-steps";
import { lastEndedStepOf, matterPeopleOf } from "../matters/matter-steps";
import type { MatterBookAndRecords, MatterView } from "../matters/matters";
import { nextStepNow, readMatterBookAndRecords } from "../matters/matters";
import { closerOf, levelsWith } from "../people/closeness";
import type { People } from "../people/read-people";
import { QUOTE_MAX } from "../search/index-rows";
import { ZONES } from "../store/memory-paths";
import { dayNow, dayStart, localDate } from "../time/zone-store";
import { oneLineOf } from "../units/units";
import type { Candidate, OpenItem } from "./open-items";
import { OVERDUE_DAYS, openItems, rankedItems } from "./open-items";
import { repliesOwed } from "./words";

// The open items the read path shows, read from the matters, his owner steps and the chats: what `read_day` lists as due. `open-items.ts` times and ranks them.

/** How a step ended, in words, with its day: none while open. */
const endingWords = ({ ending: e }: Pick<MatterStepNow, "ending">) => {
  if (!e) {
    return "";
  }
  const on = localDate(e.at);
  if (e.by === "link") {
    return ` (probably ended ${on}: "${oneLineOf(e.quote, QUOTE_MAX)}")`;
  }
  if (e.by === "todo_item") {
    return ` (${e.dropped ? "dropped" : "ticked"} ${on})`;
  }
  if (typeof e.replacedBy === "string" && e.replacedBy !== "") {
    return ` (ended ${on}: replaced by ${e.replacedBy})`;
  }
  const why = e.why === null ? "" : `: "${oneLineOf(e.why, QUOTE_MAX)}"`;
  return ` (${e.dropped ? "dropped" : "ended"} ${on}${why})`;
};

/** An open matter (or owner step) as `read_day` and a person's page list it: the open step it ranks as (`next`), who it is with, where it stands. */
function lineOf(
  v: MatterReading,
  next: MatterStepNow,
  nameOf: (ref: string) => string
) {
  const who = (label: string, refs: string[]) =>
    refs.length > 0 ? `; ${label} ${refs.map(nameOf).join(", ")}` : "";
  return `- ${v.id} ${next.day} ${next.kind}: ${next.text}${typeof next.when === "string" && next.when !== "" ? ` (for ${next.when})` : ""} (${v.name}; ${v.status}${who("owed to", v.owedTo)}${who("waiting on", v.waitingOn)}) "${oneLineOf(next.quote, QUOTE_MAX)}" (${next.ref})`;
}

/**
 * The open matters and his owner steps (`ownerStepsOf`) as open items (`matterOf`: one rule of what is open), one candidate for each open step, which the
 * rank reads as one item, its most pressing step (`rankedItems`): due on the matter's earliest open date not more than
 * `OVERDUE_DAYS` before `date`, else said on the day of its newest open step. Who a step is with is its person, else
 * who the matter is owed to, waited on, or with.
 */
export const matterItems = (
  book: readonly (MatterReading & { important?: boolean })[],
  nameOf: (ref: string) => string,
  date: string
): Candidate[] =>
  book.flatMap((v): Candidate[] => {
    const next = v.newestOpenStep;
    // An open step: a to-do, promise, wait or to-do item.
    if (!(isOpenMatter(v) && next)) {
      return [];
    }
    const open = v.openSteps;
    const since = daysBefore(date, OVERDUE_DAYS);
    const dates = open
      .flatMap((s) =>
        typeof s.when === "string" && s.when !== "" ? [s.when] : []
      )
      .toSorted();
    // A date too old to list stays its date (never said again as undated).
    const due = dates.find((d) => d >= since) ?? dates.at(0);
    const people = matterPeopleOf(v);
    const item = {
      id: v.id,
      important: v.important,
      people,
      priority: open.find(
        (s) => typeof s.priority === "string" && s.priority !== ""
      )?.priority,
      projects: v.projects,
      said: typeof due === "string" && due !== "" ? undefined : next.day,
      urgent: open.some((s) => s.urgent === true),
      when: due,
    };
    const isCandidateKind = (kind: string): kind is Candidate["kind"] =>
      kind === "promise" ||
      kind === "todo_item" ||
      kind === "reply" ||
      kind === "to_do" ||
      kind === "waiting_on_someone";
    return open.flatMap((s) =>
      isCandidateKind(s.kind)
        ? [
            {
              ...item,
              at: s.at,
              kind: s.kind,
              line: lineOf(v, s, nameOf),
              person: s.with ?? people[0],
            },
          ]
        : []
    );
  });

const itemLine = (i: OpenItem) => `${i.line}${i.overdue ? " (overdue)" : ""}`;

/**
 * What `read_day` lists as due on `date` (`openItems`, apps/server/src/memory/lookups/open-items.ts, which times and ranks):
 * the open matters (`matterItems`) and the replies he owes, due by their dates.
 */
export function dueOf(
  date: string,
  { items, ...context }: Awaited<ReturnType<typeof dueContext>>
) {
  return openItems(items, { ...context, date }).map(itemLine);
}

/**
 * The matters that ended on `day` (a local day), by their steps: closed, and the newest ending among their to-dos,
 * promises, waits and to-do items falls on it. A trip done by quiet has no ending and is not listed. Each with that last
 * step, to say how it ended. Pure.
 */
export function doneOnOf<V extends Pick<MatterReading, "lifecycle" | "steps">>(
  book: readonly V[],
  day: string,
  dayOf: (at: string) => string
) {
  return book.flatMap((v) => {
    const last = lastEndedStepOf(v);
    return last?.ending && dayOf(last.ending.at) === day
      ? [{ last, matter: v }]
      : [];
  });
}

/** The matters that ended on `date` (`doneOnOf`): each with its name and how its last step ended. */
export const doneOf = (book: readonly MatterReading[], date: string) =>
  doneOnOf(book, date, localDate).map(({ last, matter }) => ({
    how: `${last.text}${endingWords(last)}`,
    matter,
  }));

/** `doneOf` as `read_day` lines, each with the matter's id and status. */
const doneLinesOf = (book: readonly MatterReading[], date: string) =>
  doneOf(book, date).map(
    ({ how, matter: m }) => `- ${m.id} ${m.name} [${m.status}]: ${how}`
  );

/** What the rank reads besides the items (`rankedItems`): his goals' projects in order, and each person's closeness, inner first. */
export const rankContextOf = (people: People) => ({
  goals: goalProjects(people.truth.me.goals),
  levels: new Map(
    [...levelsWith(people)].map(([p, l]) => [
      p,
      ClosenessLevel.options.indexOf(closerOf(l)),
    ])
  ),
});

/**
 * The running matters: those whose next step is an agent's request he has not answered (`nextStepNow` over
 * `requestsForOwner`: his pick of 4 Dec 2026, a fresh ask before old steps), then those he marked important, then in the order the
 * rank gives their open step (`matterItems`, `rankedItems`: his urgent flag or mark and priority, due by today first,
 * kind, his goals, closeness, then newer first), those with no open step after them, newest first.
 */
export function rankedMattersOf(
  book: MatterView[],
  nameOf: (ref: string) => string,
  today: string,
  {
    requestsForOwner,
    ...context
  }: ReturnType<typeof rankContextOf> & {
    requestsForOwner: Parameters<typeof nextStepNow>[1];
  }
) {
  const rank = new Map(
    rankedItems(matterItems(book, nameOf, today), {
      date: today,
      ...context,
    }).map((item, i) => [item.id, i])
  );
  const asked = new Set(
    book
      .filter(
        (v) => nextStepNow(v, requestsForOwner)?.kind === "wait_owner_request"
      )
      .map((v) => v.id)
  );
  const isAsked = (v: MatterView) => asked.has(v.id);
  const newest = (v: MatterView) => v.steps.at(-1)?.at ?? "";
  return book.toSorted(
    (a, b) =>
      Number(!isAsked(a)) - Number(!isAsked(b)) ||
      Number(!a.important) - Number(!b.important) ||
      (rank.get(a.id) ?? book.length) - (rank.get(b.id) ?? book.length) ||
      newest(b).localeCompare(newest(a))
  );
}

/**
 * What `dueOf` needs besides the index, read before it opens (nothing awaits while the index is open); `matters`, the
 * book as of today, spares a caller asking many days its read.
 */
export async function dueContext(
  date: string,
  people: People,
  matters?: MatterBookAndRecords
) {
  // His present gates which days have come; `end` and the said days are recorded days (history).
  const today = dayNow();
  const end = Math.min(
    clock().getTime(),
    dayStart(daysBefore(date, -1)).getTime()
  );
  const [read, replies, shown] = await Promise.all([
    matters
      ? Promise.resolve(matters)
      : readMatterBookAndRecords(people, today),
    repliesOwed(new Date(end), people),
    shownDays(date),
  ]);
  const book = visibleMatterBookOf(read.book);
  const ownerSteps = visibleMatterBookOf(read.ownerSteps);
  return {
    ...rankContextOf(people),
    done: doneLinesOf(book, date),
    items: [
      ...matterItems([...book, ...ownerSteps], people.nameOf, date),
      ...replies,
    ],
    // Only noticed (no card): the one read that lists them all, as they stand today.
    open: rankedItems(matterItems(ownerSteps, people.nameOf, today), {
      date: today,
      ...rankContextOf(people),
    }).map(itemLine),
    shown,
    today,
  };
}

/** Per-log-file cache of review `mcp.call` id->dates, keyed by file + zones change stamp so historical logs are parsed once. */
const shownFileCache = new BoundedCache<
  string,
  { days: Map<string, string[]>; stamp: string }
>(32);

function shownInLogFile(
  name: string,
  zonesStamp: string
): Map<string, string[]> {
  const filePath = join(LOG_DIR, name);
  const stamp = `${readChangeStamp([filePath])}|${zonesStamp}`;
  const cached = shownFileCache.get(filePath);
  if (cached?.stamp === stamp) {
    return cached.days;
  }
  const perId = new Map<string, Set<string>>();
  for (const c of logEvents<Call>(name, "mcp.call", LOG_DIR)) {
    if (!isReviewCall(c)) {
      continue;
    }
    const on = localDate(c.at);
    for (const id of c.ids ?? []) {
      let set = perId.get(id);
      if (!set) {
        set = new Set();
        perId.set(id, set);
      }
      set.add(on);
    }
  }
  const days = new Map([...perId].map(([id, s]) => [id, [...s]]));
  shownFileCache.set(filePath, { days, stamp });
  return days;
}

/** The days before `date` on which the agent's daily review got each id from `read_day` (the logged `mcp.call` ids). */
async function shownDays(date: string) {
  const days = new Map<string, Set<string>>();
  const zonesStamp = readChangeStamp([ZONES]);
  const files = (await logDays(LOG_DIR))
    .slice(0, OVERDUE_DAYS + 2)
    .toReversed();
  for (const name of files) {
    for (const [id, onDays] of shownInLogFile(name, zonesStamp)) {
      for (const on of onDays) {
        if (!(on < date)) {
          continue;
        }
        let set = days.get(id);
        if (!set) {
          set = new Set();
          days.set(id, set);
        }
        set.add(on);
      }
    }
  }
  return new Map([...days].map(([id, d]) => [id, [...d]]));
}
