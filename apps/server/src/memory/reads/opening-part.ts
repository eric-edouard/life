import { daysBefore } from "../../core/clock";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import { wall } from "../time/zone-store";

/**
 * Where an open check stands on his opening screen (his words of 4 Dec 2026), the one rule for what needs him: `now`
 * (what waits on him right now: the badge), `questions` (Life's own questions, for when he has a moment), `done`
 * (what Life reads as probably done, his word to confirm).
 */
export type OpeningPart = "now" | "questions" | "done";

/**
 * A your move card's key for how its step is asked (`askOfStep`): a symbol, so it rides with the check through every
 * copy (`{...c}`) but never reaches the wire (JSON drops symbol keys); `openingPart` says where it stands.
 */
export const HOW_ASKED: unique symbol = Symbol("how asked");

interface Rankable {
  /** His complaint on it at work with the caretaker: it then leaves his opening screen. */
  beingFixed?: unknown;
  deadline: string | null;
  group: RequestForOwnerGroup;
  /** A your move card's: whether it is due (`now`) and whether it is on its matter's page only (`askOfStep`). */
  [HOW_ASKED]?: HowAsked;
}

/** What waits on him right now: something broken (`fix`), an agent's decision, what Life cannot answer at all (a name with no person, an ambiguous Contacts card). */
const NOW = new Set<RequestForOwnerGroup>([
  "fix",
  "agent question",
  "name",
  "contacts card",
]);

const isMove = (c: Pick<Rankable, "group">) => c.group === "your move";

/**
 * A check's part of his opening screen (`OpeningPart`), null when it is not on it: `now` for what `NOW` names and his
 * step `askOfStep` says is due; `done` ("Done, or still on?", his pick of 6 Dec 2026: his app is his inbox) for an
 * ending check (its step reads probably done until his word) and every other step of his, quiet ones included;
 * `questions` for the rest (a voice to name, a guess in use, a new matter's offer). Never there: a hidden step (on its
 * matter's page only), or a card the caretaker is at work on (`beingFixed`).
 */
export const openingPartOf = (c: Rankable): OpeningPart | null => {
  if (c.beingFixed) {
    return null;
  }
  if (isMove(c)) {
    if (c[HOW_ASKED]?.isMoveHidden) {
      return null;
    }
    return c[HOW_ASKED]?.isBlocking ? "now" : "done";
  }
  if (c.group === "ending") {
    return "done";
  }
  return NOW.has(c.group) ? "now" : "questions";
};

/**
 * How his open step is asked (his words of 28 Nov 2026), pure: never hidden here (the matter gate hides, `askOf` in
 * `your-move.ts`); it blocks when its due day (`due`, a whole date) is within his `askWithinDays`, passed included.
 */
export const askOfStep = (
  due: string | undefined,
  today: string,
  askWithinDays = PREFERENCE_DEFAULTS.askWithinDays
) => ({
  isBlocking: due !== undefined && due <= daysBefore(today, -askWithinDays),
  isMoveHidden: false,
});

/** How a check is asked (`askOfStep`), quiet when its matter's gate says so (`askOf` in `your-move.ts`). */
export type HowAsked = ReturnType<typeof askOfStep> & { isQuiet?: boolean };

/** Whether a check shows in his inbox: every kind but an ending check, which his opening screen (`done`) and its matter's page ask (the cognitive-load rule of 22 Nov 2026), nor a your move card the matter gate hides (on its matter's page only). */
export const isInboxRequestForOwner = (
  c: Pick<Rankable, "group" | typeof HOW_ASKED>
) => c.group !== "ending" && !c[HOW_ASKED]?.isMoveHidden;

/** Important: the gate read it high, or he marked its matter. */
const isImportant = (c: Orderable) =>
  c.importance === "high" || Boolean(c.matter?.important);

interface Orderable extends Rankable {
  /** When it was asked (a decision's `at`), a your move card's step's day, else its newest evidence. */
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
    Number(Boolean(a.beingFixed)) - Number(Boolean(b.beingFixed)) ||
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

/** A matter's place among the asks: those the caretaker is fixing keep to their own group, never pulled ahead with its other asks. */
const matterKeyOf = (c: Orderable) => {
  const id = c.matter?.id ?? c.ridesOn.matterIds[0];
  return id && `${c.beingFixed ? "fixing " : ""}${id}`;
};

/**
 * His inbox's order, the one rule: what is broken first, then the decisions his agents ask (his pick of 4 Dec 2026:
 * old steps of his own buried them), then his your move cards by his ranking of their matters (`matterRankOf`), then by
 * deadline still ahead, soonest first (a passed one ranks as none), then what is important (`isImportant`), then the longest waiting; a quiet your move card (a
 * private, uncertain or low impact matter's, `matterGateOf`) after all of those; the asks the caretaker is fixing last. Then a matter's asks follow its first one; an ask with no matter keeps its place.
 */
export const inboxOrderOf = <C extends Orderable>(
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

/** How many of `list` wait on him right now (`now`): the app's badge, and the one place to change what it counts. */
export const nowCountOf = (list: Rankable[]) =>
  list.filter((c) => openingPartOf(c) === "now").length;

/** The inbox counts by group, for the badge, and for deadlines due by the end of the owner's current day. */
export function inboxOf(list: Rankable[], now: Date, zone: string | undefined) {
  const today = wall(now.toISOString(), zone).day;
  return {
    counts: Object.fromEntries(
      [...Map.groupBy(list, (c) => c.group)].map(([g, l]) => [g, l.length])
    ),
    deadlinesToday: list.filter(
      (c) => c.deadline && wall(c.deadline, zone).day <= today
    ).length,
    now: nowCountOf(list),
    total: list.length,
  };
}
