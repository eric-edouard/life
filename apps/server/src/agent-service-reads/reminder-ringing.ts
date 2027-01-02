import type { Database } from "bun:sqlite";
import { join } from "node:path";

import { z } from "zod";

import { clock, DAY, MIN } from "../core/clock";
import { readJson } from "../core/files";
import type { NotificationSound } from "../core/notification-sound";
import { LIFE_STATE_DIR } from "../core/paths";
import { HeldRing } from "../wire/main-session-wire";
import type { Reminder } from "./reminder-reads";
import {
  isPutOff,
  nextTimeOf,
  openRemindersOf,
  reminderPushIdOf,
  zoneOfReminder,
} from "./reminder-reads";
import {
  everyOf,
  isJudgedSchedule,
  isOnEvent,
  nextRingOf,
  zonedAt,
} from "./reminder-schedule";

// His iPhones ring reminders by themselves, so they ring with the computer off (docs/glossary.md, "ringing phone"). Life
// works out each ring's moment here; each phone sets them as notifications and says which it holds; a ring a phone holds
// is not pushed to that phone.

/** iOS keeps 64 waiting notifications an app, its own few others among them. */
const MOST_RINGS = 60;
/** A phone silent longer isn't counted when Life says whether the computer is needed. */
const HEARD_WITHIN = 7 * DAY;

export interface PhoneRing {
  /** Rung as an alarm, through silent mode and Focus. */
  alarm?: true;
  /** When it rings. */
  at: string;
  /** The time it is for: `at`, or earlier when it rings again because nobody answered. */
  due: string;
  id: string;
  line?: string;
  pushId: string;
  /** One repeating notification for every ring from `at` on, in his phone's zone: each day at that hour, or each minute. */
  repeat?: "day" | "minute";
  revision: number;
  ring: number;
  /** What it plays; none: his choice for reminders. */
  sound?: NotificationSound;
  title: string;
  /** Set as his wall clock reads it, so it follows him to a new zone; none: the instant `at`. */
  wall?: string;
}

type Zoned = Temporal.ZonedDateTime;

const wallOf = (z: Zoned) =>
  z.toPlainDateTime().toString({ smallestUnit: "minute" });

const Phone = z.object({
  held: z.array(HeldRing),
  isAlarmRefused: z.boolean().optional(),
  isAllowed: z.boolean(),
  seenAt: z.string(),
  token: z.string().optional(),
});
type Phone = z.infer<typeof Phone>;

// Two files, one writer each: what each phone says (the gateway) and who held each ring Life rang (the tick).
export const reminderPhonesPath = () =>
  join(LIFE_STATE_DIR, "reminder-phones.json");
export const reminderRungPath = () =>
  join(LIFE_STATE_DIR, "reminder-rung.json");
export const readReminderPhones = (): Record<string, Phone> =>
  z.record(z.string(), Phone).safeParse(readJson(reminderPhonesPath())).data ??
  {};
export const readReminderRung = (): Record<string, string[]> =>
  z
    .record(z.string(), z.array(z.string()))
    .safeParse(readJson(reminderRungPath())).data ?? {};

/** Whether a phone rings his reminders by itself. */
export const isPhoneRinging = (now = clock()) =>
  Object.values(readReminderPhones()).some(
    (p) => p.isAllowed && now.getTime() - Date.parse(p.seenAt) < HEARD_WITHIN
  );

/** Whether he refused Life's alarms on every iPhone heard from lately that was asked. */
export const isAlarmRefused = (now = clock()) => {
  const asked = Object.values(readReminderPhones()).filter(
    (p) =>
      p.isAlarmRefused !== undefined &&
      now.getTime() - Date.parse(p.seenAt) < HEARD_WITHIN
  );
  return asked.length > 0 && asked.every((p) => p.isAlarmRefused === true);
};

/** Whether `h` is the ring of `r` for `at`; `isScheduled`: one of its schedule's own times, which a repeat covers. */
const isSameRing = (
  h: HeldRing,
  r: Pick<Reminder, "id" | "revision" | "zone">,
  at: string,
  isScheduled: boolean
) => {
  if (h.id !== r.id || h.revision !== r.revision) {
    return false;
  }
  if (h.repeat === true) {
    return isScheduled && Date.parse(at) > Date.parse(h.at) - MIN;
  }
  return h.wall === undefined
    ? Math.abs(Date.parse(h.at) - Date.parse(at)) < MIN
    : h.wall === wallOf(zonedAt(at, zoneOfReminder(r)));
};

/** Whether he refused Life's alarms and no iPhone heard from lately lets its notifications through either. */
export const isNeitherAllowed = (now = clock()) =>
  isAlarmRefused(now) && !isPhoneRinging(now);

/** How the next ring of alarm reminder `r` stands with his iPhones: set only once a phone says it holds that ring. */
export const alarmStandingOf = (r: Reminder) => {
  if (isJudgedSchedule(r.schedule)) {
    return "rings as a notification: an alarm needs its time set ahead on his iPhone";
  }
  if (everyOf(r.schedule)?.unit === "minute") {
    return "rings as a notification: an alarm can't repeat every minute";
  }
  if (isNeitherAllowed()) {
    return "won't ring on his iPhone: it lets neither Life's alarms nor its notifications through";
  }
  const next = nextTimeOf(r);
  const scheduled = nextRingOf(r.schedule, zoneOfReminder(r), r.last);
  const isScheduled =
    !isPutOff(r) && next?.epochMilliseconds === scheduled?.epochMilliseconds;
  const held =
    next === undefined
      ? []
      : Object.values(readReminderPhones()).flatMap((p) =>
          p.held.filter(
            (h) =>
              (p.isAllowed || h.alarm === true) &&
              isSameRing(h, r, next.toInstant().toString(), isScheduled)
          )
        );
  if (held.some((h) => h.alarm === true)) {
    return "set as an alarm on his iPhone";
  }
  if (isAlarmRefused()) {
    return "rings as a notification: his iPhone doesn't allow Life's alarms";
  }
  return held.length > 0
    ? "rings as a notification: his iPhone holds it, not as an alarm"
    : "not yet confirmed by his iPhone";
};

/** The phones that set the ring of `r` for `at` themselves, each with its push token. */
export const phonesHolding = (
  r: Pick<Reminder, "id" | "revision" | "zone">,
  at: string,
  isScheduled: boolean
): { token?: string }[] =>
  // An alarm sounds with notifications off.
  Object.values(readReminderPhones()).filter((p) =>
    p.held.some(
      (h) =>
        (p.isAllowed || h.alarm === true) && isSameRing(h, r, at, isScheduled)
    )
  );

/** The push tokens of the phones that rang `entry`'s ring themselves. */
export const tokensRungFor = (entry: number): string[] =>
  readReminderRung()[String(entry)] ?? [];

const isoOf = (z: Zoned) => z.toInstant().toString();

/** Whether `r` is one time each day or every minute with nothing else to it: one repeating notification says all of it. */
const repeatOf = (r: Reminder): PhoneRing["repeat"] => {
  if (isOnEvent(r.schedule)) {
    return undefined;
  }
  const { between, days, every, monthDays, times, until } = r.schedule;
  const isPlain =
    every?.n === 1 &&
    [between, days, monthDays, times, until].every((v) => v === undefined) &&
    r.again_minutes === null &&
    r.zone === null &&
    !isPutOff(r);
  if (!isPlain) {
    return undefined;
  }
  return every.unit === "day" || every.unit === "minute"
    ? every.unit
    : undefined;
};

/** Minutes and hours, and a moment he said as a duration, are instants; the rest are what the clock reads where he is. */
const isFloatingRing = (r: Reminder) => {
  const unit = everyOf(r.schedule)?.unit;
  return (
    r.zone === null &&
    !isOnEvent(r.schedule) &&
    !r.schedule.at.endsWith("Z") &&
    unit !== "minute" &&
    unit !== "hour"
  );
};

/** The moments reminder `r` rings from `now` on, soonest first: of a judged one (`isJudgedSchedule`), only a ring already told, again. */
function ringsOf(r: Reminder, now: Date): PhoneRing[] {
  const zone = zoneOfReminder(r);
  const here = zonedAt(now, zone);
  const every = everyOf(r.schedule);
  const isFloating = isFloatingRing(r);
  // An alarm can't repeat by the minute.
  const isAlarm = r.alarm === 1 && every?.unit !== "minute";
  const ringAt = (at: Zoned, due: Zoned, isWall: boolean): PhoneRing => ({
    ...(isAlarm ? { alarm: true } : {}),
    at: isoOf(at),
    due: isoOf(due),
    id: r.id,
    ...(r.line === null ? {} : { line: r.line }),
    pushId: reminderPushIdOf(r.id),
    revision: r.revision,
    ring: r.ring,
    ...(r.sound === null ? {} : { sound: r.sound }),
    title: r.title,
    ...(isWall ? { wall: wallOf(at) } : {}),
  });
  const isAhead = (z: Zoned) => z.epochMilliseconds > now.getTime();
  const ringAfter = (...after: Zoned[]) =>
    isJudgedSchedule(r.schedule)
      ? undefined
      : nextRingOf(r.schedule, zone, ...after);
  const out: PhoneRing[] = [];
  // A ring from `first`, then again as the record says: until it stops mattering or the next time takes its place.
  const chain = (first: Zoned, due: Zoned, isWall: boolean, till?: Zoned) => {
    const isOver = (z: Zoned) =>
      r.stale_minutes !== null &&
      z.epochMilliseconds >= due.epochMilliseconds + r.stale_minutes * MIN;
    const isReplaced = (z: Zoned) =>
      till !== undefined && z.epochMilliseconds >= till.epochMilliseconds;
    let at = first;
    while (out.length < MOST_RINGS && !isOver(at)) {
      if (isAhead(at)) {
        out.push(ringAt(at, due, isWall && at === first));
      }
      if (r.again_minutes === null) {
        return;
      }
      at = at.add({ minutes: r.again_minutes });
      if (isReplaced(at)) {
        return;
      }
    }
  };
  const again = r.again_at === null ? undefined : zonedAt(r.again_at, zone);
  let after = [r.last, here];
  if (again && isPutOff(r)) {
    // His Later: that moment, and nothing of the schedule before it.
    after = [r.last, here, again];
    chain(again, again, false, ringAfter(...after));
  } else if (
    again &&
    r.entry_id !== null &&
    r.answered === null &&
    r.due_at !== null
  ) {
    chain(again, zonedAt(r.due_at, zone), false, ringAfter(...after));
  }
  const repeat = repeatOf(r);
  while (out.length < MOST_RINGS) {
    const due = ringAfter(...after);
    if (!due) {
      break;
    }
    // A repeating notification fires from now on, whatever `at`: only for one due within its own period.
    // A day where he is: 23 or 25 hours when the clocks change.
    const nextPeriod = here.add(
      repeat === "minute" ? { minutes: 1 } : { days: 1 }
    );
    if (repeat && due.epochMilliseconds <= nextPeriod.epochMilliseconds) {
      return [
        ...out,
        { ...ringAt(due, due, repeat === "day" && isFloating), repeat },
      ];
    }
    chain(due, due, isFloating, ringAfter(due));
    after = [due];
  }
  return out;
}

const bySoonest = (a: PhoneRing, b: PhoneRing) =>
  Date.parse(a.at) - Date.parse(b.at);

/**
 * What a ringing phone sets, as many as iOS keeps: every open reminder's next ring first, so one that rings over and over
 * never crowds another out, then the soonest of the rest.
 */
export const phoneRingsOf = (db: Database, now = clock()): PhoneRing[] => {
  const each = openRemindersOf(db).map((r) => ringsOf(r, now));
  const next = each.flatMap((rings) => rings.slice(0, 1));
  const later = each.flatMap((rings) => rings.slice(1));
  return [...next.toSorted(bySoonest), ...later.toSorted(bySoonest)]
    .slice(0, MOST_RINGS)
    .toSorted(bySoonest);
};
