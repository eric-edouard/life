import type { Database } from "bun:sqlite";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  isPutOff,
  reminderById,
  zoneOfReminder,
} from "../../agent-service-reads/reminder-reads";
import {
  dueRingOf,
  isEveryTime,
  isLookedBefore,
  isOnEvent,
  zonedAt,
} from "../../agent-service-reads/reminder-schedule";
import { saidOnEntry } from "../../agent-service-reads/thread-history-reads";
import { shownEntryOf } from "../../agent-service-reads/thread-reads";
import type { EventRow } from "../../agent-service-reads/turn-event-reads";
import { clock } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { ownerMomentNow } from "../../host/owner-requests/owner-state";
import { NothingToRun } from "../contracts/contract";
import { eventsDataOf } from "../contracts/wake-rule";
import { eventsOfLook } from "../store/reminder-writes";
import { lookingAt } from "./reminder-assignment";

// What a turn that judges one of his reminders is told (docs/glossary.md, "judged reminder"): how to judge, its standing
// instructions, and the reminder with what woke it, as data.

export const REMINDER_PROMPT = "reminder-judge.v2";

/** The packet as text, from what was read for it. Pure: its live prompt cases send exactly these fields. */
export const reminderPacketOf = (p: {
  events: readonly Pick<EventRow, "name" | "payload">[];
  moment: string;
  now: string;
  /** What an earlier look put off with `until`, to judge again. */
  seenBefore?: readonly Pick<EventRow, "name" | "payload">[];
  reminder: {
    /** For one told every time: what it last told, so what that covered is not told again. */
    lastTold?: { at: string; said: string };
    /** For a good moment: the time from which it is looked for. */
    lookingSince?: string;
    line: string | null;
    revision: number;
    said: string;
    /** For one looked at before it rings: when it does. */
    ringsAt?: string;
    /** The time news counts from, when that is later than `setAt`. */
    newsFrom?: string;
    setAt: string;
    title: string;
    waitsFor: unknown;
  };
}) =>
  [
    `## The reminder\n${asDataOf("reminder", JSON.stringify(p.reminder, null, 1))}`,
    `## What came\n${eventsDataOf(p.events)[0] ?? "Nothing new: the time to look has come."}`,
    ...eventsDataOf(p.seenBefore ?? []).map((d) => `## Looked at before\n${d}`),
    `## Now\n${p.now}\n${p.moment}`,
  ].join("\n\n");

/** `reminderPacketOf` the reminder that `s` judges, as it is now. */
export async function readReminderPacket(
  db: Database,
  s: AssignmentRow,
  events: readonly Pick<EventRow, "name" | "payload">[]
) {
  const now = clock();
  const moment = (await ownerMomentNow(now)).line;
  const r =
    s.reminder_id === null ? undefined : reminderById(db, s.reminder_id);
  if (!r) {
    throw new NothingToRun("the reminder is gone");
  }
  // `settle_reminder` would refuse every outcome: never a paid turn for that.
  const due = lookingAt(r, now);
  if (due === undefined) {
    throw new NothingToRun("nothing of it waits to be judged");
  }
  const zone = zoneOfReminder(r);
  const here = zonedAt(now, zone);
  const { schedule } = r;
  const since =
    isOnEvent(schedule) || isLookedBefore(schedule) || isPutOff(r)
      ? undefined
      : dueRingOf(schedule, r.last, here);
  const told =
    isEveryTime(schedule) &&
    r.entry_id !== null &&
    shownEntryOf(db, r.entry_id) !== undefined
      ? saidOnEntry(db, r.entry_id)
      : null;
  const seenBefore = eventsOfLook(db, r.id);
  return reminderPacketOf({
    events,
    ...(seenBefore.length > 0 ? { seenBefore } : {}),
    moment,
    now: here.toString({ smallestUnit: "minute" }),
    reminder: {
      ...(told
        ? {
            lastTold: {
              at: zonedAt(told.at, zone).toString({ smallestUnit: "minute" }),
              said: told.said,
            },
          }
        : {}),
      line: r.line,
      ...(since
        ? { lookingSince: since.toString({ smallestUnit: "minute" }) }
        : {}),
      revision: r.revision,
      ...(isLookedBefore(schedule) && due !== true
        ? { ringsAt: due.toString({ smallestUnit: "minute" }) }
        : {}),
      said: r.said,
      ...(isOnEvent(schedule) &&
      Date.parse(s.opened_at) > Date.parse(r.created_at)
        ? {
            newsFrom: zonedAt(s.opened_at, zone).toString({
              smallestUnit: "minute",
            }),
          }
        : {}),
      setAt: r.created_at,
      title: r.title,
      waitsFor: schedule,
    },
  });
}
