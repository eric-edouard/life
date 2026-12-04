import { clock, daysBefore } from "../core/clock";
import type { CheckGroup } from "../core/names";
import { wall, zoneNow } from "./zones";

/** `blocks`: a registered agent waits on him, or Life cannot answer at all; `improves`: Life already uses its guess, or only asks. */
export type Urgency = "blocks" | "improves";

/**
 * A your move card's key for how its step is asked (`askOfStep`): a symbol, so it rides with the check through every
 * copy (`{...c}`) but never reaches the wire (JSON drops symbol keys); `urgency` says what blocks.
 */
export const HOW_ASKED: unique symbol = Symbol("how asked");

interface Rankable {
  /** His complaint on it at work with the caretaker: it then only improves. */
  beingFixed?: unknown;
  deadline: string | null;
  group: CheckGroup;
  /** A your move card's: whether it blocks him and whether it is on its matter's page only (`askOfStep`). */
  [HOW_ASKED]?: ReturnType<typeof askOfStep>;
}

/**
 * What blocks (the badge): something broken that needs him (`fix`), an agent's decision, and what Life cannot answer at
 * all (a name with no person, an ambiguous Contacts card); then his own step (`your move`), only when `askOfStep` says
 * it blocks. Never one the caretaker is at work on (`beingFixed`). Everything else (a voice to name, his yes of
 * 26 Nov 2026 to "Voices to name"; Life's guesses in use, an offer) improves.
 */
const BLOCKING = new Set<CheckGroup>([
  "fix",
  "decision",
  "name",
  "contacts card",
  "your move",
]);

const isMove = (c: Pick<Rankable, "group">) => c.group === "your move";

export const urgencyOf = (c: Rankable): Urgency =>
  BLOCKING.has(c.group) &&
  !c.beingFixed &&
  (!isMove(c) || c[HOW_ASKED]?.isBlocking)
    ? "blocks"
    : "improves";

/**
 * How his open step is asked (his words of 28 Nov 2026), pure: never hidden here (the attention gate hides, `askOf` in
 * `your-move.ts`); it blocks when its due day (`due`, a whole date) is within 3 days, passed included.
 */
export const askOfStep = (due: string | undefined, today: string) => ({
  isBlocking: due !== undefined && due <= daysBefore(today, -3),
  isMoveHidden: false,
});

/** Whether a check shows in his inbox: every kind but an ending check, which shows on its matter's page (`checksOnMatterOf`): its link is Life's evidence, the step reads probably done until his word (the cognitive-load rule of 22 Nov 2026); nor a your move card `askOfStep` hides. */
export const isInboxCheck = (c: Pick<Rankable, "group" | typeof HOW_ASKED>) =>
  c.group !== "ending" && !c[HOW_ASKED]?.isMoveHidden;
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

const before = (a: Orderable, b: Orderable) =>
  Number(Boolean(a.beingFixed)) - Number(Boolean(b.beingFixed)) ||
  Number(b.group === "fix") - Number(a.group === "fix") ||
  Number(b.group === "decision") - Number(a.group === "decision") ||
  matterRankOf(a) - matterRankOf(b) ||
  Number(b.deadline !== null) - Number(a.deadline !== null) ||
  (a.deadline ?? "").localeCompare(b.deadline ?? "") ||
  Number(!isImportant(a)) - Number(!isImportant(b)) ||
  a.day.localeCompare(b.day) ||
  a.ref.localeCompare(b.ref);

/** A matter's place among the asks: those the caretaker is fixing keep to their own group, never pulled ahead with its other asks. */
const matterKeyOf = (c: Orderable) => {
  const id = c.matter?.id ?? c.ridesOn.matterIds[0];
  return id && `${c.beingFixed ? "fixing " : ""}${id}`;
};

/**
 * His inbox's order, the one rule: what is broken first, then the decisions his agents ask (his pick of 4 Dec 2026:
 * old steps of his own buried them), then his your move cards by his ranking of their matters (`matterRankOf`), then by
 * deadline, soonest first, then what is important (`isImportant`), then the longest waiting; the asks the caretaker is
 * fixing last. Then a matter's asks follow its first one; an ask with no matter keeps its place.
 */
export const inboxOrderOf = <C extends Orderable>(list: C[]): C[] => {
  const sorted = list.toSorted(before);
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

/** How many of `list` block him: the app's badge, and the one place to change what it counts. */
export const blockingCountOf = (list: Rankable[]) =>
  list.filter((c) => urgencyOf(c) === "blocks").length;

/** The inbox counts by group, for the badge, and for deadlines due by the end of the owner's current day. */
export function inboxOf(list: Rankable[], now = clock()) {
  const zone = zoneNow();
  const today = wall(now.toISOString(), zone).day;
  return {
    blocking: blockingCountOf(list),
    counts: Object.fromEntries(
      [...Map.groupBy(list, (c) => c.group)].map(([g, l]) => [g, l.length])
    ),
    deadlinesToday: list.filter(
      (c) => c.deadline && wall(c.deadline, zone).day <= today
    ).length,
    total: list.length,
  };
}
