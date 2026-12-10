import { clock, daysBefore } from "../../core/clock";
import type { Call } from "../../core/log";
import { isReviewCall, recentEvents } from "../../core/log";
import { ClosenessLevel } from "../../records/closeness-line";
import { goalProjects } from "../../records/owner-text";
import { isOpenMatter } from "../matters/matter-events";
import type { MatterReading, MatterStepNow } from "../matters/matter-steps";
import { lastEndedStepOf, matterPeopleOf } from "../matters/matter-steps";
import type { MatterBookAndRecords, MatterView } from "../matters/matters";
import { nextStepNow, readMatterBookAndRecords } from "../matters/matters";
import { closerOf, levelsWith } from "../people/closeness";
import type { People } from "../people/read-people";
import { QUOTE_MAX } from "../search/index-rows";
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
  return e.replacedBy
    ? ` (ended ${on}: replaced by ${e.replacedBy})`
    : ` (${e.dropped ? "dropped" : "ended"} ${on}: "${oneLineOf(e.why, QUOTE_MAX)}")`;
};

/** An open matter (or owner step) as `read_day` and a person's page list it: the open step it ranks as (`next`), who it is with, where it stands. */
function lineOf(
  v: MatterReading,
  next: MatterStepNow,
  nameOf: (ref: string) => string
) {
  const who = (label: string, refs: string[]) =>
    refs.length > 0 ? `; ${label} ${refs.map(nameOf).join(", ")}` : "";
  return `- ${v.id} ${next.day} ${next.kind}: ${next.text}${next.when ? ` (for ${next.when})` : ""} (${v.name}; ${v.status}${who("owed to", v.owedTo)}${who("waiting on", v.waitingOn)}) "${oneLineOf(next.quote, QUOTE_MAX)}" (${next.ref})`;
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
    const dates = open.flatMap((s) => (s.when ? [s.when] : [])).toSorted();
    // A date too old to list stays its date (never said again as undated).
    const due = dates.find((d) => d >= since) ?? dates.at(0);
    const people = matterPeopleOf(v);
    const item = {
      id: v.id,
      important: v.important,
      people,
      priority: open.find((s) => s.priority)?.priority,
      projects: v.projects,
      said: due ? undefined : next.day,
      urgent: open.some((s) => s.urgent),
      when: due,
    };
    return open.map((s) => ({
      ...item,
      at: s.at,
      kind: s.kind as Candidate["kind"],
      line: lineOf(v, s, nameOf),
      person: s.with ?? people[0],
    }));
  });

const itemLine = (i: OpenItem) => `${i.line}${i.overdue ? " (overdue)" : ""}`;

/**
 * What `read_day` lists as due on `date` (`openItems`, apps/server/src/memory/reads/open-items.ts, which times and ranks):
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
 * The running matters: those whose next step is an agent's decision he has not answered (`nextStepNow` over
 * `decisions`: his pick of 4 Dec 2026, a fresh ask before old steps), then those he marked important, then in the order the
 * rank gives their open step (`matterItems`, `rankedItems`: his urgent flag or mark and priority, due by today first,
 * kind, his goals, closeness, then newer first), those with no open step after them, newest first.
 */
export function rankedMattersOf(
  book: MatterView[],
  nameOf: (ref: string) => string,
  today: string,
  {
    decisions,
    ...context
  }: ReturnType<typeof rankContextOf> & {
    decisions: Parameters<typeof nextStepNow>[1];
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
      .filter((v) => nextStepNow(v, decisions)?.kind === "wait_decision")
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
  const { book, ownerSteps } =
    matters ?? (await readMatterBookAndRecords(people, today));
  return {
    ...rankContextOf(people),
    done: doneLinesOf(book, date),
    items: [
      ...matterItems([...book, ...ownerSteps], people.nameOf, date),
      ...(await repliesOwed(new Date(end))),
    ],
    shown: await shownDays(date),
    today,
  };
}

/** The days before `date` on which the agent's daily review got each id from `read_day` (the logged `mcp.call` ids). */
async function shownDays(date: string) {
  const days = new Map<string, Set<string>>();
  const calls = await recentEvents<Call>(OVERDUE_DAYS + 2, "mcp.call");
  for (const c of calls) {
    const on = localDate(c.at);
    if (isReviewCall(c) && on < date) {
      for (const id of c.ids ?? []) {
        days.set(id, (days.get(id) ?? new Set()).add(on));
      }
    }
  }
  return new Map([...days].map(([id, d]) => [id, [...d]]));
}
