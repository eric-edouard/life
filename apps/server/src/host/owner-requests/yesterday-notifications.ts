import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { undeletedReminders } from "../../agent-service-reads/reminder-reads";
import { isGoneOf, toldNowSince } from "../../agent-service-reads/thread-reads";
import { cached } from "../../core/cached";
import { clock, daysBefore, iso, MIN } from "../../core/clock";
import { logDays, logEvents, logFileOf } from "../../core/log";
import { readPreferences } from "../../core/settings";
import { deletionsNow } from "../../memory/corrections/corrections";
import { readInstructionsAt } from "../../memory/matters/instructions";
import {
  effectsOf,
  ONLY_ASKED,
} from "../../memory/owner-requests/gate-verdict";
import {
  isFaceIdInlineHold,
  isStandingSendHold,
} from "../../memory/owner-requests/owner-request-delivery";
import {
  requestInstructionsAt,
  withDraftPerson,
} from "../../memory/owner-requests/owner-request-problems";
import { readDeliveredLinesSince } from "../../memory/owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { Delivered } from "../../memory/owner-requests/submitted-request-events";
import {
  CARD_FOLD,
  isHiddenByDeletion,
} from "../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestsByIds } from "../../memory/owner-requests/submitted-requests";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { linkWordsOf } from "../../memory/refs/refs";
import { dayNow, dayRange } from "../../memory/time/zone-store";
import { readLastSettingChange } from "../health/owner-changes";
import type { AtLevels } from "./yesterday-at-levels";
import { atLevelsOf } from "./yesterday-at-levels";

// What Life asked or told him yesterday, for Settings' Notifications page: the gate's own `delivered` lines read back,
// nothing guessed again. Only his phone reads it (`setting-tools.ts`): it carries the cards' titles.

export interface YesterdayNotification {
  /** What it would have done at each interruption level, his real one included; absent when what is stored doesn't explain what the gate did. */
  atLevels?: AtLevels;
  /** When the gate last decided on it by the day's end: when it let it through, or held its push. */
  at: string;
  /** His instructions that held it, when one did and its line says so (`Delivered.decidedBy`). */
  heldBy?: string[];
  /** Until when it was held that day; absent when it never was. */
  heldUntil?: string;
  id: string;
  /** His instructions that let it through at once. */
  letThroughBy?: string[];
  /** `pushed`: his phone's push went out; `silent`: it reached the open requests and no push will come; `held`: no push yet at the day's end, and one may still come (one only waiting to be asked for is `silent`). */
  result: "held" | "pushed" | "silent";
  /** His instructions that kept it from pushing. */
  silencedBy?: string[];
  title: string;
}

/** His yesterday, as `read_settings` carries it. */
export interface YesterdayNotifications {
  /** His local day, `YYYY-MM-DD`. */
  day: string;
  notifications: YesterdayNotification[];
}

/** The rules of a card his own act delivered: his typed words and edits are no news to him. */
const HIS_OWN = new Set(["hand edit", "remainder"]);

/** What ends a card, as its fold keeps it. */
interface Settled {
  answer?: { at: string };
  doneSeen?: { at: string; state: string };
  withdrawn?: { at: string };
}

/** A local day, in ms. */
interface DayRange {
  from: number;
  to: number;
}

/**
 * What the gate last said of a card by the day's end, from its `delivered` lines alone, when it can make a row: a
 * delivery that day, or a hold. Read before any card is loaded.
 */
function lastLineOf(lines: readonly Delivered[], { from, to }: DayRange) {
  const last = lines.findLast((l) => Date.parse(l.at) < to);
  return last === undefined ||
    last.verdict === "send_back" ||
    // His typed card's delivery names no rule.
    last.rules === undefined ||
    last.rules.some((r) => HIS_OWN.has(r)) ||
    (last.verdict === "deliver" && Date.parse(last.at) < from)
    ? undefined
    : last;
}

/** Whether `l` only waits because he did not ask for it: no push is on its way. */
const isOnlyAsked = (l: Delivered) => l.rules?.includes(ONLY_ASKED) === true;

/** When it was over: answered, seen done, or withdrawn; NaN while none. */
const settledAtOf = ({ answer, doneSeen, withdrawn }: Settled) =>
  Date.parse(
    (answer ?? (doneSeen?.state === "seen" ? doneSeen : withdrawn))?.at ?? ""
  );

/**
 * One card's row for the day from `from` to `to`, from its `delivered` lines in order; none when nothing reached him or
 * was held then. `pushedAt`: each push that went out for it. Pure.
 */
export function notificationOf(
  card: Pick<SubmittedRequestForOwner, "deadline" | "id" | "title"> & Settled,
  lines: readonly Delivered[],
  pushedAt: readonly number[],
  day: DayRange
): YesterdayNotification | undefined {
  const last = lastLineOf(lines, day);
  if (last === undefined) {
    return undefined;
  }
  const row = { at: last.at, id: card.id, title: card.title };
  if (last.verdict === "hold") {
    // A hold's push may still come, however late the gate looks (`deliveryOf`), until he settles the card or its deadline passes.
    const settledAt = settledAtOf(card);
    const isSettled = settledAt < day.to;
    const overAt = isSettled ? settledAt : Date.parse(card.deadline);
    // An inline Face ID check he settled in place, or a message that went by itself, never waited on him.
    if (
      overAt < day.from ||
      (isSettled && (isFaceIdInlineHold(last) || isStandingSendHold(last)))
    ) {
      return undefined;
    }
    if (isOnlyAsked(last)) {
      return { ...row, result: "silent" };
    }
    return {
      ...row,
      ...heldOf(last),
      result: overAt < day.to ? "silent" : "held",
    };
  }
  const at = Date.parse(last.at);
  const hold = lines.findLast(
    (l) =>
      l.verdict === "hold" &&
      !isOnlyAsked(l) &&
      Date.parse(l.at) <= at &&
      l.until !== undefined &&
      // An agent's own revision is a hold over as it is written: it held nothing.
      Date.parse(l.until) > Math.max(day.from, Date.parse(l.at))
  );
  const ids = last.decidedBy;
  return {
    ...row,
    ...(hold ? heldOf(hold) : {}),
    ...(ids && last.rules?.includes("interrupt") === true
      ? { letThroughBy: ids }
      : {}),
    result: pushedAt.some((t) => t >= at) ? "pushed" : "silent",
    ...(ids && last.silent === true ? { silencedBy: ids } : {}),
  };
}

const heldOf = ({ decidedBy, until }: Delivered) => ({
  ...(decidedBy ? { heldBy: decidedBy } : {}),
  ...(until !== undefined ? { heldUntil: until } : {}),
});

/** When each card's push went out from `from`, by card id: the voice server took it (`requestForOwner.push_accepted`). */
const readPushes = (from: string) =>
  cached(`yesterday's pushes:${from}`, 5 * MIN, async () => {
    const pushes = new Map<string, number[]>();
    for (const name of (await logDays()).filter((n) => n >= logFileOf(from))) {
      for (const e of logEvents<{ at: string; ref?: unknown }>(
        name,
        "requestForOwner.push_accepted"
      )) {
        if (typeof e.ref === "string") {
          pushes.set(e.ref, [...(pushes.get(e.ref) ?? []), Date.parse(e.at)]);
        }
      }
    }
    return pushes;
  });

/**
 * What notified him besides cards: each reminder's ring, the same at every level, and what Life told him now, silent
 * under Only what I ask and otherwise what happened (`wouldRing`: only his level kept it quiet).
 */
export async function readOtherNotifications({
  from,
  to,
}: DayRange): Promise<YesterdayNotification[]> {
  const rang: { at: string; id: string; ring: number }[] = [];
  const accepted = new Set<number>();
  const wouldRing = new Set<number>();
  const isThen = (at: string) => Date.parse(at) >= from && Date.parse(at) < to;
  for (const name of (await logDays()).filter(
    (n) => n >= logFileOf(iso(from))
  )) {
    for (const e of logEvents<{ at: string; id?: unknown; ring?: unknown }>(
      name,
      "agent-service.reminder"
    )) {
      if (typeof e.id === "string" && typeof e.ring === "number") {
        rang.push({ at: e.at, id: e.id, ring: e.ring });
      }
    }
    for (const e of logEvents<{ at: string; entryId?: unknown }>(
      name,
      "thread.accepted"
    )) {
      accepted.add(Number(e.entryId));
    }
    for (const e of logEvents<{
      at: string;
      entryId?: unknown;
      wouldRing?: unknown;
    }>(name, "agent-service.tell_now")) {
      if (e.wouldRing === true) {
        wouldRing.add(Number(e.entryId));
      }
    }
  }
  const read = readAgentServiceStore((db) => {
    const gone = deletionsNow().refs;
    const titles = new Map(
      undeletedReminders(db).map((r) => [r.id, r.title] as const)
    );
    const rings = rang.flatMap((r) => {
      const title = titles.get(r.id);
      return title !== undefined && isThen(r.at)
        ? [{ at: r.at, id: `${r.id}:${r.ring}`, title }]
        : [];
    });
    const told = toldNowSince(db, iso(from)).filter(
      (e) => isThen(e.at) && !isGoneOf(gone, e)
    );
    return [
      ...rings.map((row): YesterdayNotification => ({
        ...row,
        atLevels: {
          asked: { result: "pushed" },
          high: { result: "pushed" },
          medium: { result: "pushed" },
        },
        result: "pushed",
      })),
      ...told.map((e): YesterdayNotification => {
        const isPushed = accepted.has(e.id);
        const elsewhere: AtLevels["high"] = isPushed
          ? { result: "pushed" }
          : wouldRing.has(e.id)
            ? { isAbout: true, result: "pushed" }
            : { result: "silent" };
        return {
          at: e.at,
          atLevels: {
            asked: {
              ...(isPushed ? { isAbout: true } : {}),
              result: "silent",
            },
            high: elsewhere,
            medium: elsewhere,
          },
          id: `thread:${e.id}`,
          result: isPushed ? "pushed" : "silent",
          title: linkWordsOf(e.said),
        };
      }),
    ];
  }, undefined);
  return (read.state === "ok" ? read.value : undefined) ?? [];
}

/** Each row with what its card would have done at each level (`atLevelsOf`); a card asked before his deadline margin last changed gets none: which margin decided it is not stored. */
export function withLevels(
  rows: readonly {
    card: SubmittedRequestForOwner;
    own: readonly Delivered[];
    row: YesterdayNotification;
  }[],
  day: DayRange,
  people: Pick<People, "resolve">
): YesterdayNotification[] {
  const { cardDeadlineMarginHours: marginHours } = readPreferences();
  const marginSince = Date.parse(
    readLastSettingChange("preferences.cardDeadlineMarginHours")?.at ?? iso(0)
  );
  const instructionsAt = readInstructionsAt();
  return rows.map(({ card, own, row }) => {
    if (Date.parse(card.at) < marginSince) {
      return row;
    }
    const wordsAt = requestInstructionsAt(
      withDraftPerson(people, card),
      instructionsAt
    );
    const atLevels = atLevelsOf(card, own, row.result, {
      ...day,
      effectsAt: (at) => effectsOf(wordsAt(new Date(at)), new Date(card.at)),
      marginHours,
    });
    return atLevels ? { ...row, atLevels } : row;
  });
}

/**
 * His yesterday (his local day): each card the gate delivered or held then, each reminder's ring and what Life told him
 * now, oldest first. A card he deleted is not shown, nor one sent back to its agent, nor his own typed ones.
 */
export async function readYesterdayNotifications(
  now = clock()
): Promise<YesterdayNotifications> {
  const day = daysBefore(dayNow(now), 1);
  const range = dayRange(day, day);
  const from = Date.parse(range.from ?? iso(now.getTime()));
  const during = { from, to: Date.parse(range.to) };
  const lines = Map.groupBy(
    readDeliveredLinesSince(new Date(from), CARD_FOLD).map((l) =>
      Delivered.parse(JSON.parse(l))
    ),
    (l) => l.id
  );
  // Loading a card is the slow part, and most have nothing to show.
  const shown = [...lines].flatMap(([id, own]) =>
    lastLineOf(own, during) ? [id] : []
  );
  const deleted = deletionsNow().refs;
  const pushes = await readPushes(iso(from));
  const rows = readSubmittedRequestsByIds(shown, now)
    .filter((d) => !isHiddenByDeletion(deleted, d))
    .flatMap((card) => {
      const own = lines.get(card.id) ?? [];
      const row = notificationOf(card, own, pushes.get(card.id) ?? [], during);
      return row ? [{ card, own, row }] : [];
    })
    .toSorted((a, b) => Date.parse(a.row.at) - Date.parse(b.row.at));
  return {
    day,
    notifications: [
      ...withLevels(rows, during, await readPeople()),
      ...(await readOtherNotifications(during)),
    ].toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at)),
  };
}
