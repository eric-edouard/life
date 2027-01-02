import type { SourceEvent } from "../../records/source";
import { chatGroups } from "../../records/source";
import { daysFrom } from "../matters/matter-steps";

// Open items (Stage 4b, his request of 21 Oct): everything someone still has to do is Life's own state, derived on
// every read from the records that already hold each fact (the observations, memory/ledger.jsonl, his chats), never
// stored, ranked by code. The actions backend is one interface to it: without one this still holds.

// The views: what `read_day` lists as due, and what a person's page lists as open with them (read-open-items.ts
// gathers the candidates, each with its line: an open matter or an owner step, `matter-steps.ts`, or a reply owed). Timing decides when an item shows, rank decides the order; no model writes either, and nothing is stored.

/** One candidate open item, with the line `read_day` shows for it. */
export interface Candidate {
  /** When it was said or made: newer first at the same rank. */
  at: string;
  /** Life's id: a matter's (`matter_`, or the observation's or to-do item's of a matter of one), a chat message's. */
  id: string;
  /** Its matter is marked important by his word (`MatterView.important`): ranks with his urgent flag. */
  important?: boolean;
  kind: "promise" | "todo_item" | "reply" | "to_do" | "waiting_on_someone";
  line: string;
  /** Everyone in it, whatever their role: whose page lists it. */
  people?: string[];
  /** Who it is with, for the rank: their closeness, inner first. */
  person?: string;
  priority?: string;
  projects?: string[];
  /** The day it was said, for one with no day of its own (an undated to-do, promise or wait; a reply he owes: their last word). */
  said?: string;
  urgent?: boolean;
  /** Its day, when it has one. */
  when?: string;
}
export type OpenItem = Candidate & { overdue: boolean };

/** When an item said with no day of its own is shown again, after the day after. */
export const AGAIN_DAYS = 3;

/** How many days late a dated item is still listed, labelled, so a missed daily review is caught up. */
export const OVERDUE_DAYS = 7;
/** Said in this many days or less: recent, ranked before an older item (#2141), and read as said this week. */
export const RECENT_DAYS = 7;

/** Owed to him (he can only chase it); every other open item is his to do, a promise included (decision 11b). */
export const isOwedToHim = (c: Candidate) => c.kind === "waiting_on_someone";

/**
 * Whether an item shows on `date`, each at most twice: a dated one on its day (the daily review reads tomorrow too, so
 * the day before as well), then, only if a review never showed it twice (`shown`), up to `OVERDUE_DAYS` late; a
 * waiting one on its day; one said with no day (an undated to-do, promise or wait, a reply he owes) the day after
 * and 3 days after.
 */
function timely(c: Candidate, date: string, today: string, shown: string[]) {
  const { when } = c;
  if (typeof when !== "string" || when === "") {
    // Said with no day of its own: the day after and `AGAIN_DAYS` after, only as those days come (the review reads
    // tomorrow too); then stale, never due again.
    const late =
      typeof c.said === "string" && c.said !== ""
        ? daysFrom(c.said, date)
        : Number.NaN;
    return (late === 1 || late === AGAIN_DAYS) && date <= today;
  }
  const late = daysFrom(when, date);
  if (isOwedToHim(c)) {
    return late === 0;
  }
  // Shown in Due: on a day from the one before its day (its ids elsewhere in `read_day` don't count).
  const inDue = shown.filter((d) => daysFrom(d, when) <= 1).length;
  return (
    late === 0 ||
    (late > 0 && late <= OVERDUE_DAYS && inDue < 2 && date <= today)
  );
}

/**
 * Whether a day lifts an item in the rank on `date`: due that day or missed at most `OVERDUE_DAYS` ago. A day missed
 * longer ago stays overdue (labelled, and still blocking) but no longer leads the order: his pick of 4 Dec 2026, so a
 * fresh step is not buried under October's.
 */
const isDueNow = (when: string | undefined, date: string) =>
  when !== undefined && when <= date && daysFrom(when, date) <= OVERDUE_DAYS;

const PRIORITY = ["high", "medium", "low"];
/** Who owes whom: a reply he owes and his promise first, owed to him last (he can only chase it). */
const KIND = {
  promise: 0,
  reply: 0,
  to_do: 1,
  todo_item: 1,
  waiting_on_someone: 2,
};

/**
 * Every open item, ranked: his urgent flag or important mark, then his priority; one due now (`isDueNow`) before one
 * that is not; one said in the last `RECENT_DAYS` (its newest step) before an older one (#2141: recency over age); who owes whom; the first of his goals it
 * serves (`goals`: each goal's project ids, his order); closeness to whoever it is with (`levels`: 0 inner); newer
 * first. Candidates sharing an id (a matter's open steps) are one item, ranked as the most pressing of them.
 */
export function rankedItems(
  candidates: Candidate[],
  {
    date,
    goals = [],
    levels = new Map(),
  }: { date: string; goals?: string[][]; levels?: Map<string, number> }
): OpenItem[] {
  const goal = (c: Candidate) => {
    const g = goals.findIndex((ids) =>
      ids.some((p) => c.projects?.includes(p) === true)
    );
    return g === -1 ? goals.length : g;
  };
  // When an item (all its candidates: a matter's open steps) was last said: a matter is as fresh as its newest step.
  const newest = new Map<string, string>();
  for (const c of candidates) {
    if (c.at > (newest.get(c.id) ?? "")) {
      newest.set(c.id, c.at);
    }
  }
  const key = (c: OpenItem): number[] => [
    c.urgent === true || c.important === true ? 0 : 1,
    typeof c.priority === "string" &&
    c.priority !== "" &&
    PRIORITY.includes(c.priority)
      ? PRIORITY.indexOf(c.priority)
      : PRIORITY.length,
    isDueNow(c.when, date) ? 0 : 1,
    daysFrom((newest.get(c.id) ?? c.at).slice(0, 10), date) <= RECENT_DAYS
      ? 0
      : 1,
    KIND[c.kind],
    goal(c),
    (typeof c.person === "string" && c.person !== ""
      ? levels.get(c.person)
      : undefined) ?? 4,
  ];
  const rank = (a: OpenItem, b: OpenItem) => {
    const [x, y] = [key(a), key(b)];
    const i = x.findIndex((v, k) => v !== y[k]);
    return i === -1 ? b.at.localeCompare(a.at) : (x[i] ?? 0) - (y[i] ?? 0);
  };
  const seen = new Set<string>();
  return candidates
    .map((c) => ({ ...c, overdue: (c.when ?? date) < date }))
    .toSorted(rank)
    .filter((c) => {
      if (seen.has(c.id)) {
        return false;
      }
      seen.add(c.id);
      return true;
    });
}

/**
 * The open items due on `date` (`timely`), ranked (`rankedItems`). `shown`: the days a daily review was already given
 * each id (`read_day`'s answers).
 */
export function openItems(
  candidates: Candidate[],
  {
    shown = new Map(),
    today,
    ...rank
  }: Parameters<typeof rankedItems>[1] & {
    shown?: Map<string, string[]>;
    /** His day now: what the review reads ahead of it shows no undated item. */
    today?: string;
  }
) {
  // Timely first: a matter shows as the most pressing of its steps due now.
  return rankedItems(
    candidates.filter((c) =>
      timely(c, rank.date, today ?? rank.date, shown.get(c.id) ?? [])
    ),
    rank
  );
}

/**
 * The 1:1 chats whose last word is theirs (audit 5, the glazier): of each chat with words in `events` (oldest first, his
 * last 60 days), the last message, when it is theirs and he wrote in that chat. `direct`: whether it is 1:1
 * (`isDirect`), never a name; an empty line (a system line) is no word.
 */
export function owed(
  events: SourceEvent[],
  direct: (e: SourceEvent, others: number) => boolean
) {
  const out: SourceEvent[] = [];
  for (const list of chatGroups(events).values()) {
    // A file alone (a photo, a voice note) is a word too.
    const said = list.filter(
      (e) => e.text.trim() !== "" || (e.files?.length ?? 0) > 0
    );
    const last = said.at(-1);
    const others = new Set(said.filter((e) => !e.fromMe).map((e) => e.sender));
    if (
      last &&
      !last.fromMe &&
      said.some((e) => e.fromMe) &&
      direct(last, others.size)
    ) {
      out.push(last);
    }
  }
  return out;
}
