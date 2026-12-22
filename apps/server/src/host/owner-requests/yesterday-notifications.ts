import { cached } from "../../core/cached";
import { clock, daysBefore, iso, MIN } from "../../core/clock";
import { logDays, logEvents, logFileOf } from "../../core/log";
import { readPreferences } from "../../core/settings";
import { deletionsNow } from "../../memory/corrections/corrections";
import {
  readInstructions,
  readInstructionsAt,
} from "../../memory/matters/instructions";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { readLaterUntil } from "../../memory/owner-requests/defer-owner-request";
import {
  cardHoldsOf,
  effectsOf,
} from "../../memory/owner-requests/gate-verdict";
import { isFaceIdInlineHold } from "../../memory/owner-requests/owner-request-delivery";
import { requestInstructionsAt } from "../../memory/owner-requests/owner-request-problems";
import { readDeliveredLinesSince } from "../../memory/owner-requests/owner-request-store";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { Delivered } from "../../memory/owner-requests/submitted-request-events";
import {
  CARD_FOLD,
  isHiddenByDeletion,
} from "../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestsByIds } from "../../memory/owner-requests/submitted-requests";
import { dayNow, dayRange } from "../../memory/time/zone-store";
import { cardNotifyNow } from "./owner-request-push";
import type { AtLevels, StoredFacts } from "./yesterday-at-levels";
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
  /** `pushed`: his phone's push went out; `silent`: it reached his inbox and no push will come; `held`: no push yet at the day's end, and one may still come. */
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

/** When he answered it or its agent withdrew it; NaN while neither. */
const settledAtOf = (card: {
  answer?: { at: string };
  withdrawn?: { at: string };
}) => Date.parse((card.answer ?? card.withdrawn)?.at ?? "");

/**
 * One card's row for the day from `from` to `to`, from its `delivered` lines in order; none when nothing reached him or
 * was held then. `pushedAt`: each push that went out for it. Pure.
 */
export function notificationOf(
  card: Pick<SubmittedRequestForOwner, "deadline" | "id" | "title"> & {
    answer?: { at: string };
    withdrawn?: { at: string };
  },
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
    // An inline Face ID check he settled in place was never in his inbox.
    if (overAt < day.from || (isSettled && isFaceIdInlineHold(last))) {
      return undefined;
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
      Date.parse(l.at) <= at &&
      l.until !== undefined &&
      Date.parse(l.until) > day.from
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

/** Whether a push of `card` that did not happen would have reached his phone: a mute or a Later is kept without its day. */
const reachOf = (
  card: SubmittedRequestForOwner,
  own: readonly Delivered[],
  pushedAt: readonly number[],
  isPutOff: boolean,
  notifyOf: Awaited<ReturnType<typeof cardNotifyNow>>
): StoredFacts["reach"] => {
  if (pushedAt.length > 0) {
    return "sure";
  }
  if (notifyOf(card.draft) === "off") {
    return "muted";
  }
  const wasLetThrough = own.some(
    (l) => l.verdict === "deliver" && l.silent !== true
  );
  return wasLetThrough || isPutOff || card.draft?.chat !== undefined
    ? "unknown"
    : "sure";
};

/** Each row with what its card would have done at each level (`atLevelsOf`). */
async function withLevels(
  rows: readonly {
    card: SubmittedRequestForOwner;
    own: readonly Delivered[];
    pushedAt: readonly number[];
    row: YesterdayNotification;
  }[],
  day: DayRange,
  now: Date
): Promise<YesterdayNotification[]> {
  if (rows.length === 0) {
    return [];
  }
  const holds = cardHoldsOf(readPreferences());
  const instructionsAt = readInstructionsAt();
  const wordsChangedAt = readInstructions().flatMap((i) => [
    Date.parse(i.at),
    ...(i.until === undefined ? [] : [Date.parse(i.until)]),
  ]);
  const putOffUntil = readLaterUntil(new Date(day.from));
  const notifyOf = rows.some((r) => r.card.draft?.chat !== undefined)
    ? await cardNotifyNow(now)
    : () => "on" as const;
  const matterNow = readMergedInto();
  return rows.map(({ card, own, pushedAt, row }) => {
    const over = [settledAtOf(card), Date.parse(card.handEditedAt ?? "")];
    const settledAt = Math.min(...over.filter((t) => !Number.isNaN(t)));
    const wordsAt = requestInstructionsAt(
      { draft: card.draft, matter: card.matter, project: card.project },
      instructionsAt
    );
    const atLevels = atLevelsOf(card, own, row.result, {
      ...day,
      effectsAt: (at) => effectsOf(wordsAt(new Date(at)), new Date(card.at)),
      holds,
      isNotUsefulNow:
        card.matter !== undefined &&
        readMatterById(matterNow(card.matter))?.feedback === "not_useful",
      reach: reachOf(
        card,
        own,
        pushedAt,
        putOffUntil(card.id, card.deadline) !== undefined,
        notifyOf
      ),
      settledAt,
      wordsChangedAt,
    });
    return atLevels ? { ...row, atLevels } : row;
  });
}

/**
 * His yesterday (his local day): each card the gate delivered or held then, oldest first. A card he deleted is not
 * shown, nor one sent back to its agent, nor his own typed ones.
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
      const pushedAt = pushes.get(card.id) ?? [];
      const row = notificationOf(card, own, pushedAt, during);
      return row ? [{ card, own, pushedAt, row }] : [];
    })
    .toSorted((a, b) => Date.parse(a.row.at) - Date.parse(b.row.at));
  return { day, notifications: await withLevels(rows, during, now) };
}
