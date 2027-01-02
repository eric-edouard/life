import { join } from "node:path";

import { clock, daysBefore, HOUR, MIN } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { readJson, writeJson } from "../../core/files";
import { withSyncLock } from "../../core/lock";
import { systemZone } from "../../core/platform";
import { settings } from "../../core/settings";
import type { Quota } from "../../models/contract/model-call";
import {
  billingBasisOf,
  hasModelProvider,
  llmFor,
  providerOf,
  quota,
  readEngine,
  readEngineCheck,
  readMemoryLoginStamp,
} from "../../models/llm";
import { OUT } from "../store/memory-paths";
import { dayStart, localTime, wall } from "../time/zone-store";
import type { Window } from "../time/zone-time";

// The nightly's schedule: launchd starts it every 30 minutes, and this decides whether a start does anything (what
// runs, the backup's turn, the night's state).

/** The night's first hour, by the Mac's clock: late enough that a night out is over and read whole (his decision, 11 Nov 2026; 02:00 before). */
export const FIRST_HOUR = 5;
/** From this hour a daily job no longer waits for the night: past the night's three tries, spread by `isTooSoon`. */
export const AFTER_NIGHT_HOUR = FIRST_HOUR + 4;
export const MAX_ATTEMPTS = 3;
/** Whether `used` failed tries leave none: every scheduled job's one rule. */
export const isOutOfTries = (used: number) => used >= MAX_ATTEMPTS;
/** A scheduled job's day: its tries and how the last went (`nightly`, `backup`, `bridges`). */
export interface JobState {
  attempts: number;
  date: string;
  /** The report's last email, kept apart from whether the night's memory work succeeded: why it failed, and when each last happened. */
  deliveryError?: string;
  deliveryFailedAt?: string;
  deliveryOkAt?: string;
  /** The account all three speak of. */
  deliveryTo?: string;
  /** The report's day last tried by email: written before the mail is handed over, so a day is never tried twice. */
  deliveryTriedFor?: string;
  /** When the last failed try ended: its wait counts from there, never from its start (a night may run for hours). */
  failedAt?: string;
  /** The instant the job's tick started, for comparing its date in the host's current zone. */
  lastAt: string;
  /** When the last successful night ended: what the next report counts from. */
  okAt?: string;
  status: "ok" | "failed";
}

/** The host's civil date and hour on this tick, used by all three jobs and the forecast. */
export function scheduleAt(
  now: Date,
  zone = systemZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone
) {
  const { day: date, hms } = wall(now.toISOString(), zone);
  return { date, hour: Number(hms.slice(0, 2)), now, zone };
}

type ScheduleTime = ReturnType<typeof scheduleAt>;

/**
 * A failed try waits an hour per try used before the next (05:00, 06:00, 08:00): a cause that lasts a few minutes (a
 * temp folder gone, the network) no longer takes all three tries, a tick apart (1 Dec 2026).
 */
const retryAt = (state: JobState) =>
  Date.parse(state.failedAt ?? state.lastAt) + state.attempts * HOUR;
const isTooSoon = (now: Date, state: JobState) =>
  now.getTime() < retryAt(state);

/** Whether a job is done for the tick's day: ok, or out of tries. A try waiting its turn (`isTooSoon`) is not. */
export const isDoneFor = (
  { date }: Pick<ScheduleTime, "date">,
  state: JobState | undefined
) =>
  state?.date === date &&
  (state.status === "ok" || isOutOfTries(state.attempts));

/** Run, or skip silently: too early, done for the day (the failure email went at the last try), or too soon after a failure. */
export function decide(
  tick: ScheduleTime,
  state: JobState | undefined
): "run" | "skip" {
  if (tick.hour < FIRST_HOUR) {
    return "skip";
  }
  if (state?.date !== tick.date) {
    return "run";
  }
  return isDoneFor(tick, state) || isTooSoon(tick.now, state) ? "skip" : "run";
}

/** A daily job's turn (the backup, the bridges' restart): once the night is done for the day (`isDoneFor`) or
 * from 09:00 (`AFTER_NIGHT_HOUR`: a night stuck or never recorded must not cost the day's job), then `decide`'s rule on the job's own state. */
export const afterNightDue = (
  tick: ScheduleTime,
  night: JobState | undefined,
  job: JobState | undefined
) =>
  (isDoneFor(tick, night) || tick.hour >= AFTER_NIGHT_HOUR) &&
  decide(tick, job) === "run";

/** One subscription call at a time even when usage is unavailable. Metered engines keep their own limits. */
export const historyLimitOf = (engine: Engine) =>
  billingBasisOf(engine) === "meteredUsageCost" ? undefined : 1;

/** Preserve interactive capacity on each subscription. */
export const reservePercent = () => settings().subscriptionReservePercent ?? 75;

/** True while `q` is over the reserve, until its window resets; an unread quota holds nothing. */
export const reserved = (
  q: Partial<Quota> | undefined,
  now = clock().getTime()
) =>
  (q?.used ?? 0) > reservePercent() &&
  !(
    q?.resetsAt !== undefined &&
    q.resetsAt !== null &&
    q.resetsAt !== "" &&
    Date.parse(q.resetsAt) <= now
  );

/** The nightly email's line on the quota. */
export const quotaLine = (
  q: Quota | undefined,
  now = clock().getTime(),
  engine = readEngine()
) =>
  `${providerOf(engine).label} quota: ${q ? `${q.used}% used${typeof q.resetsAt === "string" && q.resetsAt !== "" ? `, resets ${localTime(q.resetsAt)}` : ""}` : "not read"}${reserved(q, now) ? `: over ${reservePercent()}%, imports and evaluations using this provider wait` : ""}`;

/** A bench or evaluation can override the workload provider without changing the nightly settings. */
export async function spareQuota(engine?: Engine) {
  const workload = llmFor("main", engine).engine;
  const login = readMemoryLoginStamp(workload);
  const q = await quota(workload);
  if (
    login !== readMemoryLoginStamp(workload) ||
    workload !== llmFor("main", engine).engine
  ) {
    throw new Error("Memory login changed during the quota check");
  }
  if (reserved(q)) {
    throw new Error(quotaLine(q, clock().getTime(), workload));
  }
  // An absent or already reset window permits one unit but cannot establish continuing headroom.
  return q &&
    (typeof q.resetsAt !== "string" ||
      q.resetsAt === "" ||
      Date.parse(q.resetsAt) > clock().getTime())
    ? q
    : undefined;
}

/** What the subscription of `engine` (memory's, unless said) can still give: `spare`, `over` its reserve, or `unknown` when no reading came. A metered engine always has room here. */
export const readHeadroom = async (
  engine?: Engine
): Promise<"over" | "spare" | "unknown"> => {
  if (!hasModelProvider(engine)) return "over";
  if (historyLimitOf(llmFor("main", engine).engine) === undefined) {
    return "spare";
  }
  try {
    return (await spareQuota(engine)) ? "spare" : "unknown";
  } catch {
    return "over";
  }
};

/** Whether `engine` can be asked now: installed, reachable, signed in (or its key set and in credit), and under its reserve. */
export async function mayAskEngine(engine = readEngine()) {
  const { credits, installed, isKeyRefused, keys, online, signedIn } =
    await readEngineCheck(engine);
  const isReady =
    installed &&
    online &&
    signedIn &&
    isKeyRefused !== true &&
    keys.every((k) => k.set || k.optional === true) &&
    (credits === null || credits > 0);
  return isReady && (await readHeadroom(engine)) !== "over";
}

const HEADROOM_READ_EVERY = 5 * MIN;

/** `readHeadroom` shared by a process's readers: a reading starts the provider's own program, so one holds five minutes. */
export function headroomEveryFiveMinutes(read = readHeadroom, instant = clock) {
  let headroom: ReturnType<typeof readHeadroom> | undefined;
  let engine: Engine | undefined;
  let readAt = Number.NEGATIVE_INFINITY;
  return () => {
    const at = instant().getTime();
    const selected = readEngine();
    if (
      headroom === undefined ||
      engine !== selected ||
      at - readAt >= HEADROOM_READ_EVERY
    ) {
      engine = selected;
      headroom = read();
      readAt = at;
    }
    return headroom;
  };
}

/**
 * Whether the next chunk of recent arrivals may be screened. Over the reserve one goes through each hour, so a deadline
 * is still heard. Held items stay unseen and go together later.
 */
export function arrivalsGate(read: typeof readHeadroom, instant = clock) {
  let passedAt = Number.NEGATIVE_INFINITY;
  return async (): Promise<boolean> => {
    if (!hasModelProvider()) return false;
    if ((await read()) !== "over") {
      return true;
    }
    const at = instant().getTime();
    if (at - passedAt < HOUR) {
      return false;
    }
    passedAt = at;
    return true;
  };
}

/** launchd's tick: a window opens at `earliest` and a run is expected by `latest`, if the Mac is awake and the lock is free. */
const TICK_MS = 30 * MIN;
const windowAt = (earliest: Date, why: string) => ({
  earliest: earliest.toISOString(),
  latest: new Date(earliest.getTime() + TICK_MS).toISOString(),
  why,
});
const firstHour = `${String(FIRST_HOUR).padStart(2, "0")}:00`;

/** When the next nightly may start, and why then (`decide`'s rules, read forward). */
export function nextNight(tick: ScheduleTime, state: JobState | undefined) {
  const { date, hour, now, zone } = tick;
  if (hour < FIRST_HOUR) {
    return windowAt(dayStart(date, zone, firstHour), `waits for ${firstHour}`);
  }
  if (state?.date !== date) {
    return windowAt(now, "today's night has not run yet");
  }
  const tomorrow = daysBefore(date, -1);
  // A retry falling past midnight is tomorrow's first night, at its first hour (`decide` runs none before).
  if (
    state.status === "failed" &&
    !isOutOfTries(state.attempts) &&
    retryAt(state) < dayStart(tomorrow, zone).getTime()
  ) {
    return windowAt(
      new Date(Math.max(now.getTime(), retryAt(state))),
      `retry ${state.attempts + 1} of ${MAX_ATTEMPTS} after a failure`
    );
  }
  return windowAt(
    dayStart(tomorrow, zone, firstHour),
    {
      failed: isOutOfTries(state.attempts)
        ? `${MAX_ATTEMPTS} failures today: no more tries until tomorrow`
        : "the retry falls past midnight: tomorrow's night",
      ok: "today's night succeeded",
    }[state.status]
  );
}

/** The seven days from `from`, the last cut at `last`. */
export function weekFrom(from: string, last: string): Window {
  const end = daysBefore(from, -6);
  return { from, to: end < last ? end : last };
}

/** The weeks from `since` to `today`, oldest first (`weekFrom`): what a step reads when it spans more than one. */
export function weeksFrom(since: string, today: string) {
  const weeks: Window[] = [];
  for (let from = since; from <= today; from = daysBefore(from, -7)) {
    weeks.push(weekFrom(from, today));
  }
  return weeks;
}

/** A scheduled job's state (`nightly`, `backup`, `bridges`). */
type Job = "nightly" | "backup" | "bridges";
const stateFile = (job: Job) => join(OUT, `${job}.json`);
/** Reads and writes a job's state in one turn across processes: a sign-in and the night both change the nightly's. */
const inStateTurn = <T>(job: Job, run: () => T) =>
  withSyncLock(`${stateFile(job)}.lock`, run);

/** The date from the attempt instant also reads old state dated in the owner's zone. */
export function readState(
  { zone }: ScheduleTime,
  job: Job = "nightly",
  read: typeof readJson = readJson
) {
  const state = read<JobState>(stateFile(job));
  return (
    state && {
      ...state,
      date: Number.isFinite(Date.parse(state.lastAt))
        ? wall(state.lastAt, zone).day
        : state.date,
    }
  );
}

/** Records the outcome of a night (or of a `job`'s run); a new day starts at zero attempts. */
export function recordState(
  tick: ScheduleTime,
  ok: boolean,
  job: Job = "nightly"
) {
  return inStateTurn(job, () => writeOutcome(tick, ok, job));
}

function writeOutcome(tick: ScheduleTime, ok: boolean, job: Job) {
  const prev = readState(tick, job);
  const attempts = prev?.date === tick.date ? prev.attempts : 0;
  const state: JobState = {
    attempts: ok ? attempts : attempts + 1,
    date: tick.date,
    ...(prev?.deliveryError !== undefined
      ? { deliveryError: prev.deliveryError }
      : {}),
    ...(prev?.deliveryFailedAt !== undefined
      ? { deliveryFailedAt: prev.deliveryFailedAt }
      : {}),
    ...(prev?.deliveryOkAt !== undefined
      ? { deliveryOkAt: prev.deliveryOkAt }
      : {}),
    ...(prev?.deliveryTo !== undefined ? { deliveryTo: prev.deliveryTo } : {}),
    ...(prev?.deliveryTriedFor !== undefined
      ? { deliveryTriedFor: prev.deliveryTriedFor }
      : {}),
    failedAt: ok ? undefined : clock().toISOString(),
    lastAt: tick.now.toISOString(),
    okAt: ok ? clock().toISOString() : prev?.okAt,
    status: ok ? "ok" : "failed",
  };
  writeJson(stateFile(job), state);
  return state;
}

/** Changes the nightly's record of its email, without altering whether memory itself succeeded; false with no night recorded. */
function changeNightlyDelivery(
  tick: ScheduleTime,
  change: (prev: JobState) => Partial<JobState> | undefined
) {
  return inStateTurn("nightly", () => {
    const prev = readState(tick, "nightly");
    const next = prev && change(prev);
    if (next === undefined) {
      return false;
    }
    writeJson(stateFile("nightly"), { ...prev, ...next });
    return true;
  });
}

/**
 * Takes the one try the report of `day` has, before the mail is handed over; false when it, or a later day's, was taken. It reads as "may
 * have gone" until `recordNightlyDelivery` says how it went, so a crash in between never says it went, nor tries again.
 */
export const reserveNightlyDelivery = (
  tick: ScheduleTime,
  day: string,
  to: string
) =>
  changeNightlyDelivery(tick, (prev) =>
    // The computer's date can go back: a day before the last one tried is over too.
    prev.deliveryTriedFor !== undefined && prev.deliveryTriedFor >= day
      ? undefined
      : {
          // What went to another account says nothing of this one.
          ...(prev.deliveryTo === to ? {} : { deliveryOkAt: undefined }),
          deliveryError: "may have gone: Life stopped before Gmail answered",
          deliveryFailedAt: clock().toISOString(),
          deliveryTo: to,
          deliveryTriedFor: day,
        }
  );

/** Records how the try `reserveNightlyDelivery` took went. */
export const recordNightlyDelivery = (
  tick: ScheduleTime,
  result: { ok: true } | { ok: false; error: string }
) =>
  changeNightlyDelivery(tick, () =>
    result.ok
      ? {
          deliveryError: undefined,
          deliveryFailedAt: undefined,
          deliveryOkAt: clock().toISOString(),
        }
      : {
          deliveryError: result.error,
          deliveryFailedAt: clock().toISOString(),
        }
  );

/** Drops the last email's failure when `isMended` says what caused it is over: the next night says how it goes. */
export const forgetNightlyDeliveryFailure = (
  tick: ScheduleTime,
  isMended: (failed: { error: string; to: string }) => boolean
) =>
  changeNightlyDelivery(tick, ({ deliveryError: error, deliveryTo: to }) =>
    error !== undefined && to !== undefined && isMended({ error, to })
      ? { deliveryError: undefined, deliveryFailedAt: undefined }
      : undefined
  );
