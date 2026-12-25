import { z } from "zod";

import { MIN } from "../core/clock";
import { EventFilter } from "../records/registered-agent";

// When a reminder rings (docs/glossary.md, "reminder"): the wall times of its schedule in a zone, and from them its next
// ring. Pure. No next time is ever stored: it is worked out from the schedule, the last time considered and the zone he is
// in now, so a trip moves it by itself.

const WALL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/u;
const RING_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const DAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const DAYS_IN_WEEK = 7;
/** Where a wall time's hour starts. */
const WALL_DATE = 11;

const isWall = (s: string) => {
  try {
    Temporal.PlainDateTime.from(s);
    return WALL.test(s);
  } catch {
    return false;
  }
};
/** A wall time, `YYYY-MM-DDTHH:MM`, read in the reminder's zone. */
export const WallTime = z
  .string()
  .refine(isWall, "a wall time, YYYY-MM-DDTHH:MM, with no offset");
const HourMinute = z.string().regex(RING_TIME, "HH:MM");

/** A schedule's fields, before they are checked together (`ReminderSchedule`). */
export const ScheduleFields = z.strictObject({
  at: z.union([WallTime, z.iso.datetime()]),
  between: z.strictObject({ from: HourMinute, to: HourMinute }).optional(),
  days: z.array(z.enum(DAY_NAMES)).min(1).optional(),
  every: z
    .strictObject({
      n: z.int().min(1).max(100_000),
      unit: z.enum(["minute", "hour", "day", "week", "month", "year"]),
    })
    .optional(),
  look: z.enum(["good_moment", "already_done"]).optional(),
  monthDays: z
    .array(
      z
        .int()
        .min(-31)
        .max(31)
        .refine((d) => d !== 0)
    )
    .min(1)
    .optional(),
  times: z.array(HourMinute).min(1).optional(),
  until: WallTime.optional(),
});
type Fields = z.infer<typeof ScheduleFields>;

const isByTheClock = (s: Pick<Fields, "every">) =>
  s.every?.unit === "minute" || s.every?.unit === "hour";

const problemOf = (s: Fields) => {
  const hasDays = s.days !== undefined || s.monthDays !== undefined;
  if (
    s.every === undefined &&
    (hasDays || s.times !== undefined || s.between !== undefined)
  ) {
    return "days, monthDays, times and between need `every`";
  }
  if (s.between !== undefined && !isByTheClock(s)) {
    return "`between` goes with every minute or hour";
  }
  if (s.between !== undefined && s.between.from >= s.between.to) {
    return "`between` starts before it ends, the same day";
  }
  if (s.times !== undefined && isByTheClock(s)) {
    return "`times` goes with every day, week, month or year";
  }
  if (s.every !== undefined && !isByTheClock(s) && !isWall(s.at)) {
    return "a day's schedule starts at a wall time";
  }
  if (s.look !== undefined && (isByTheClock(s) || !isWall(s.at))) {
    return "`look` goes with one wall time, or every day, week, month or year";
  }
  return undefined;
};

/**
 * A reminder's schedule as stored. `at`: its first time, a wall time where he is (or in the reminder's own zone), or an
 * instant (ending in Z) for a duration he said ("in 20 minutes"), which no trip or clock change moves. With `every`, it
 * repeats from there: `days` and `monthDays` keep only those days (both: "the first Monday" is mon and 1 to 7), `times`
 * several times a day, `between` the hours a minute or hour repetition runs each day, `until` its end. With `look` `good_moment` its times
 * don't ring: from each on, a turn looks for a good moment (docs/glossary.md, "judged reminder"). With `already_done`
 * they ring, and a turn looks shortly before each whether it is already done (`isLookedBefore`).
 */
export const TimedSchedule = ScheduleFields.superRefine((s, ctx) => {
  const problem = problemOf(s);
  if (problem !== undefined) {
    ctx.addIssue({ code: "custom", message: problem });
  }
});
export type TimedSchedule = z.infer<typeof TimedSchedule>;

/** An event instead of a time: what any of the filters `on` finds goes to a turn, which judges whether it is the one he meant. It tells once, or with `everyTime` at each one until he stops it. `words` say it on his phone: "When Sam writes". */
export const EventSchedule = z.strictObject({
  everyTime: z.literal(true).optional(),
  on: z.array(EventFilter).min(1).max(10),
  words: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\n\r{}]+$/u, "one plain line"),
});
type EventSchedule = z.infer<typeof EventSchedule>;

export const ReminderSchedule = z.union([EventSchedule, TimedSchedule]);
export type ReminderSchedule = z.infer<typeof ReminderSchedule>;

/** Recurring wall-time schedule for a worker's wait (`set_assignment_wake_conditions`): `TimedSchedule` without reminder-only `look`. */
export const WaitSchedule = TimedSchedule.refine(
  (s) => s.look === undefined,
  "`look` is for reminders only"
);
export type WaitSchedule = z.infer<typeof WaitSchedule>;

const isZone = (z: string) => {
  try {
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(z);
    return true;
  } catch {
    return false;
  }
};

/** An IANA time zone (e.g. `Asia/Bangkok`, `Europe/Paris`); omit to follow the owner's current zone. */
export const WaitScheduleZone = z
  .string()
  .min(1)
  .max(80)
  .refine(isZone, "not a valid IANA time zone");

/** Stored cursor value for an assignment's standing recurring wait schedule. */
export const StoredWaitSchedule = z.strictObject({
  schedule: WaitSchedule,
  zone: WaitScheduleZone.optional(),
});
export type StoredWaitSchedule = z.infer<typeof StoredWaitSchedule>;

/** Cursor key holding assignment `assignmentId`'s standing recurring wait schedule. */
export const waitScheduleCursorOf = (assignmentId: string) =>
  `schedule:${assignmentId}`;

export const isOnEvent = (s: ReminderSchedule): s is EventSchedule => "on" in s;

/** Whether a turn judges schedule `s` before it tells: an event, or a good moment. Any other rings by code alone. */
export const isJudgedSchedule = (s: ReminderSchedule) =>
  isOnEvent(s) || s.look === "good_moment";

/** Whether a turn looks before each ring of `s` whether it is already done. The ring is code's all the same. */
export const isLookedBefore = (s: ReminderSchedule) =>
  !isOnEvent(s) && s.look === "already_done";

/** Whether `s` tells at each event he meant, until he stops it. */
export const isEveryTime = (s: ReminderSchedule) =>
  isOnEvent(s) && s.everyTime === true;

/** What `s` repeats by on the clock; none: it tells once, or at each event (`isEveryTime`). */
export const everyOf = (s: ReminderSchedule) =>
  isOnEvent(s) ? undefined : s.every;

type Zoned = Temporal.ZonedDateTime;

/** How far ahead a ring is looked for: past it, the schedule never rings. */
const HORIZON_DAYS = 11 * 366;

const compare = (a: Zoned, b: Zoned) =>
  Temporal.Instant.compare(a.toInstant(), b.toInstant());
const mondayOf = (d: Temporal.PlainDate) =>
  d.subtract({ days: d.dayOfWeek - 1 });

const isNamedDay = (s: Fields, d: Temporal.PlainDate) => {
  const name = DAY_NAMES[d.dayOfWeek - 1];
  return (
    (s.days === undefined || (name !== undefined && s.days.includes(name))) &&
    (s.monthDays === undefined ||
      s.monthDays.includes(d.day) ||
      s.monthDays.includes(d.day - d.daysInMonth - 1))
  );
};

/** Whether day `d` is one of the repetition's, counted from its first day `from`. */
const isRepeatDay = (
  s: Fields,
  every: NonNullable<Fields["every"]>,
  from: Temporal.PlainDate,
  d: Temporal.PlainDate
) => {
  if (Temporal.PlainDate.compare(d, from) < 0 || !isNamedDay(s, d)) {
    return false;
  }
  const isNamed = s.days !== undefined || s.monthDays !== undefined;
  const months = (d.year - from.year) * 12 + d.month - from.month;
  if (every.unit === "day") {
    return from.until(d).days % every.n === 0;
  }
  if (every.unit === "week") {
    return isNamed
      ? (mondayOf(from).until(mondayOf(d)).days / DAYS_IN_WEEK) % every.n === 0
      : from.until(d).days % (DAYS_IN_WEEK * every.n) === 0;
  }
  if (every.unit === "month" || every.unit === "year") {
    return (
      months % (every.unit === "year" ? 12 * every.n : every.n) === 0 &&
      (isNamed || d.day === Math.min(from.day, d.daysInMonth))
    );
  }
  return true;
};

/** A ring, and the wall time asked for: in spring a skipped one rings an hour later than it says. */
interface Ring {
  asked: Temporal.PlainDateTime;
  ring: Zoned;
}

/** When wall time `asked` comes in `zone`: the first of autumn's two, unless one of `after` stands between them. */
const ringAt = (
  asked: Temporal.PlainDateTime,
  zone: string,
  after: readonly Zoned[]
): Ring => {
  const ring = asked.toZonedDateTime(zone);
  const isBehind = after.some(
    (a) =>
      a.timeZoneId === zone &&
      compare(ring, a) <= 0 &&
      Temporal.PlainDateTime.compare(asked, a.toPlainDateTime()) > 0
  );
  return {
    asked,
    ring: isBehind
      ? asked.toZonedDateTime(zone, { disambiguation: "later" })
      : ring,
  };
};

/** Whether `r` is behind `a` by the wall clock: no second 9:00 on a day he travels, whatever a clock change made of it where he lands. */
const isPastByWall = ({ asked, ring }: Ring, a: Zoned) =>
  Temporal.PlainDateTime.compare(
    a.timeZoneId === ring.timeZoneId ? ring.toPlainDateTime() : asked,
    a.toPlainDateTime()
  ) <= 0;

const startOf = (s: Fields, zone: string, after: readonly Zoned[]): Ring => {
  if (isWall(s.at)) {
    // Minutes and hours count from one instant, never moved, or their steps would shift in autumn's repeated hour.
    // shortcut: set in its second pass for a time still ahead in it, they count from the first; store an instant if that ever matters.
    return ringAt(
      Temporal.PlainDateTime.from(s.at),
      zone,
      isByTheClock(s) ? [] : after
    );
  }
  const ring = Temporal.Instant.from(s.at).toZonedDateTimeISO(zone);
  return { asked: ring.toPlainDateTime(), ring };
};

/** The rings of day `d`, in order: its `times`, or every step of its `between` hours. */
const ringsOfDay = (
  s: Fields,
  stepMs: number,
  zone: string,
  d: Temporal.PlainDate,
  after: readonly Zoned[]
): Ring[] => {
  const askedAt = (hm: string) =>
    d.toPlainDateTime(Temporal.PlainTime.from(hm));
  if (s.between === undefined) {
    return (s.times ?? [s.at.slice(WALL_DATE)])
      .map((hm) => ringAt(askedAt(hm), zone, after))
      .toSorted((a, b) => compare(a.ring, b.ring));
  }
  const at = (hm: string) => askedAt(hm).toZonedDateTime(zone);
  const [open, close] = [at(s.between.from), at(s.between.to)];
  const steps = Math.floor(
    (close.epochMilliseconds - open.epochMilliseconds) / stepMs
  );
  return Array.from({ length: steps + 1 }, (_, i) => {
    const ring = open.add({ milliseconds: i * stepMs });
    return { asked: ring.toPlainDateTime(), ring };
  });
};

const stepMsOf = (every: Fields["every"]) =>
  (every?.n ?? 1) * (every?.unit === "hour" ? 60 : 1) * MIN;

/** Every minute or hour from the first ring on, by exact time, on the days it names. */
function nextOnTheClock(s: Fields, first: Zoned, after: readonly Zoned[]) {
  const stepMs = stepMsOf(s.every);
  const ringFrom = (ms: number) =>
    first.add({
      milliseconds:
        Math.max(0, Math.ceil((ms - first.epochMilliseconds) / stepMs)) *
        stepMs,
    });
  let ring = ringFrom(
    Math.max(...after.map((a) => a.epochMilliseconds + 1), 0)
  );
  // Each turn is a day skipped.
  for (let days = 0; days < HORIZON_DAYS; days += 1) {
    if (isNamedDay(s, ring.toPlainDate())) {
      return ring;
    }
    ring = ringFrom(ring.startOfDay().add({ days: 1 }).epochMilliseconds);
  }
  return undefined;
}

function nextOnItsDays(
  s: Fields,
  every: NonNullable<Fields["every"]>,
  first: Zoned,
  after: readonly Zoned[]
) {
  const zone = first.timeZoneId;
  const from = first.toPlainDate();
  const latest = after
    .map((a) => a.toPlainDate())
    .toSorted((a, b) => Temporal.PlainDate.compare(a, b))
    .at(-1);
  // Minutes and hours count real time, days the wall clock.
  const isPast = (r: Ring) =>
    after.some((a) =>
      s.between === undefined ? isPastByWall(r, a) : compare(r.ring, a) <= 0
    );
  let day =
    latest !== undefined && Temporal.PlainDate.compare(latest, from) > 0
      ? latest.subtract({ days: 2 })
      : from;
  for (let days = 0; days < HORIZON_DAYS; days += 1) {
    if (isRepeatDay(s, every, from, day)) {
      const next = ringsOfDay(s, stepMsOf(every), zone, day, after).find(
        (r) => compare(r.ring, first) >= 0 && !isPast(r)
      );
      if (next) {
        return next.ring;
      }
    }
    day = day.add({ days: 1 });
  }
  return undefined;
}

/** The schedule's first ring in `zone` after every one of `after` (each in the zone he was in then); none: it is over, or waits for an event. */
export function nextRingOf(
  s: ReminderSchedule,
  zone: string,
  ...after: readonly Zoned[]
): Zoned | undefined {
  if (isOnEvent(s)) {
    return undefined;
  }
  const start = startOf(s, zone, after);
  const first = start.ring;
  let ring: Zoned | undefined;
  if (s.every === undefined) {
    const isPast = after.some((a) =>
      isWall(s.at) ? isPastByWall(start, a) : compare(first, a) <= 0
    );
    ring = isPast ? undefined : first;
  } else if (isByTheClock(s) && s.between === undefined) {
    ring = nextOnTheClock(s, first, after);
  } else {
    ring = nextOnItsDays(s, s.every, first, after);
  }
  if (
    ring !== undefined &&
    s.until !== undefined &&
    Temporal.PlainDateTime.compare(ring.toPlainDateTime(), s.until) > 0
  ) {
    return undefined;
  }
  return ring;
}

/** How far back the newest missed ring is looked for, nearest first, so a long sleep walks no pile of minutes. */
const LOOK_BACK = [
  { minutes: 2 },
  { hours: 2 },
  { days: 2 },
  { days: 62 },
] as const;

/** The newest ring after `last` that is due at `now`: the one that rings, however many were missed. */
export function dueRingOf(
  s: ReminderSchedule,
  last: Zoned,
  now: Zoned
): Zoned | undefined {
  const zone = now.timeZoneId;
  const isDue = (r: Zoned | undefined): r is Zoned =>
    r !== undefined && compare(r, now) <= 0;
  const first = nextRingOf(s, zone, last);
  if (!isDue(first)) {
    return undefined;
  }
  let due = first;
  for (const back of LOOK_BACK) {
    const near = nextRingOf(s, zone, last, now.subtract(back));
    if (isDue(near)) {
      due = near;
      break;
    }
  }
  for (;;) {
    const next = nextRingOf(s, zone, last, due);
    if (!isDue(next)) {
      return due;
    }
    due = next;
  }
}

/** An instant in `zone`, as a schedule reads it. */
export const zonedAt = (instant: Date | string, zone: string): Zoned =>
  Temporal.Instant.from(
    typeof instant === "string" ? instant : instant.toISOString()
  ).toZonedDateTimeISO(zone);
