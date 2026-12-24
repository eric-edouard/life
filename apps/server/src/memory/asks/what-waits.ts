import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import { wall } from "../time/zone-store";

/**
 * A your move card's key for how its step is asked: a symbol, so it rides with the check through every
 * copy (`{...c}`) but never reaches the wire (JSON drops symbol keys).
 */
export const HOW_ASKED: unique symbol = Symbol("how asked");

interface Rankable {
  deadline: string | null;
  group: RequestForOwnerGroup;
  [HOW_ASKED]?: HowAsked;
  ref: string;
}

/** The fix asks of something that worked, stopped, and Life could not repair (`host/health/broken-setup.ts`); the phone's `isBrokenSetup` is its twin. */
const BROKEN_SETUP = ["fix:broken/", "fix:signed-out/", "fix:phone-push/"];
/** Broken setup's ref of the old Unlock's alert, before every other request: the computer may open without a password. */
export const OLD_UNLOCK_REF = "fix:broken/old-unlock";

/**
 * Whether a check waits on him now, the one rule behind every count and the app's badge (the owner, 23 Dec 2026): a
 * decision an agent asked, or broken setup. Never a step of his, one of Life's own questions, or something that only
 * works with less.
 */
export const isWaitingOnOwner = (c: Pick<Rankable, "group" | "ref">) =>
  c.group === "agent question" ||
  (c.group === "fix" && BROKEN_SETUP.some((r) => c.ref.startsWith(r)));

const isMove = (c: Pick<Rankable, "group">) => c.group === "your move";

/** Life looks at a step he owes again from this many days before its due day (`askLookAtOf`). */
export const ASK_WITHIN_DAYS = 3;

/** How a matter's gate lets its your move card ask (`askOf` in `your-move.ts`): hidden, on its matter's page only; quiet, after every other. */
export interface HowAsked {
  isMoveHidden: boolean;
  isQuiet?: boolean;
}

/** Whether a check is among the open requests, all that "what's waiting on me?" lists: every kind but a your move card the matter gate hides (on its matter's page only). */
export const isListedRequest = (
  c: Pick<Rankable, "group" | typeof HOW_ASKED>
) => !c[HOW_ASKED]?.isMoveHidden;

/** Important: the gate read it high, or he marked its matter. */
const isImportant = (c: Orderable) =>
  c.importance === "high" || Boolean(c.matter?.important);

interface Orderable extends Rankable {
  /** When it was asked (a request's `at`), a your move card's step's day, else its newest evidence. */
  day: string;
  /** An agent's card the gate read as high stakes. */
  importance?: "high";
  matter: { id: string; important?: boolean } | null;
  /** A your move card's matter's place in his ranking (`rankedMattersOf`); none: after every ranked one. */
  matterRank?: number;
  ref: string;
  ridesOn: { matterIds: string[] };
}

/** A card's place by his ranking of its matter (`matterRank`; regression cases stack-2 and stack-3: his ranking beats a deadline and age): a ranked your move card's rank; every other card, and a move with none, after every ranked move. One key per card, so the order is a consistent sort. */
const matterRankOf = (c: Orderable) =>
  (isMove(c) ? c.matterRank : undefined) ?? Number.MAX_SAFE_INTEGER;

const isQuiet = (c: Orderable) => Boolean(c[HOW_ASKED]?.isQuiet);

/** A deadline still ahead: one passed no longer ranks a card first, so weeks-old asks never bury a live one (8 Dec 2026). */
const liveDeadlineOf = (c: Orderable, now: number) =>
  c.deadline !== null && Date.parse(c.deadline) >= now ? c.deadline : null;

const beforeAt = (now: number) => (a: Orderable, b: Orderable) => {
  const [da, db] = [liveDeadlineOf(a, now), liveDeadlineOf(b, now)];
  return (
    Number(b.ref === OLD_UNLOCK_REF) - Number(a.ref === OLD_UNLOCK_REF) ||
    Number(isQuiet(a)) - Number(isQuiet(b)) ||
    Number(b.group === "fix") - Number(a.group === "fix") ||
    Number(b.group === "agent question") -
      Number(a.group === "agent question") ||
    matterRankOf(a) - matterRankOf(b) ||
    Number(db !== null) - Number(da !== null) ||
    (da ?? "").localeCompare(db ?? "") ||
    Number(!isImportant(a)) - Number(!isImportant(b)) ||
    a.day.localeCompare(b.day) ||
    a.ref.localeCompare(b.ref)
  );
};

/** A matter's place among the asks. */
const matterKeyOf = (c: Orderable) => c.matter?.id ?? c.ridesOn.matterIds[0];

/**
 * The open requests' order, the one rule: what is broken first, then the requests his agents ask (his pick of 4 Dec 2026:
 * old steps of his own buried them), then his your move cards by his ranking of their matters (`matterRankOf`), then by
 * deadline still ahead, soonest first (a passed one ranks as none), then what is important (`isImportant`), then the longest waiting; a quiet your move card (a
 * private, uncertain or low impact matter's, `matterGateOf`) after all of those. Then a matter's asks follow its first one; an ask with no matter keeps its place.
 */
export const requestOrderOf = <C extends Orderable>(
  list: C[],
  now: Date
): C[] => {
  const sorted = list.toSorted(beforeAt(now.getTime()));
  const ofMatter = Map.groupBy(sorted, matterKeyOf);
  const placed = new Set<string>();
  return sorted.flatMap((c) => {
    const key = matterKeyOf(c);
    if (!key) {
      return [c];
    }
    if (placed.has(key)) {
      return [];
    }
    placed.add(key);
    return ofMatter.get(key) ?? [];
  });
};

/** How many of `list` wait on him now: the app's badge, which skips what his Later holds (`laterUntil`, `readLaterUntil`), as the phone's does. */
export const waitingCountOf = <C extends Pick<Rankable, "group" | "ref">>(
  list: readonly C[],
  laterUntil?: (c: C) => string | undefined
) =>
  list.filter((c) => isWaitingOnOwner(c) && laterUntil?.(c) === undefined)
    .length;

/** The open requests counted: by group, those waiting on him (`isWaitingOnOwner`, the badge), and those due by the end of the owner's current day. */
export function requestCountsOf(
  list: Rankable[],
  now: Date,
  zone: string | undefined,
  laterUntil?: (c: Rankable) => string | undefined
) {
  const today = wall(now.toISOString(), zone).day;
  return {
    counts: Object.fromEntries(
      [...Map.groupBy(list, (c) => c.group)].map(([g, l]) => [g, l.length])
    ),
    deadlinesToday: list.filter(
      (c) => c.deadline && wall(c.deadline, zone).day <= today
    ).length,
    total: list.length,
    waiting: waitingCountOf(list, laterUntil),
  };
}
