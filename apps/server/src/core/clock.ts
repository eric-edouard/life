import { readFileSync } from "node:fs";

/** An ISO instant, else a throw naming where it came from. */
const instantOf = (set: string, from: string) => {
  const at = Date.parse(set);
  if (Number.isNaN(at)) {
    throw new TypeError(`${from} is not an instant: ${set}`);
  }
  return at;
};

/**
 * A second Life's frozen instant (`LIFE_NOW`, an ISO instant): a frozen copy reads the same "now" on every
 * run, so the same ask reads the same lines. Never with his own data (`platform.ts` refuses it there).
 */
const FROZEN =
  typeof process.env.LIFE_NOW === "string" && process.env.LIFE_NOW !== ""
    ? instantOf(process.env.LIFE_NOW, "LIFE_NOW")
    : null;
/**
 * A replayed copy's clock (`LIFE_REPLAY_CLOCK`, a file holding an ISO instant): the replay's driver moves it through the
 * arrivals (`scripts/evals/replay.ts`), and every process of the copy reads it at each `clock()`. Never with his own data.
 */
if (
  FROZEN !== null &&
  typeof process.env.LIFE_REPLAY_CLOCK === "string" &&
  process.env.LIFE_REPLAY_CLOCK !== ""
) {
  throw new Error("LIFE_NOW and LIFE_REPLAY_CLOCK: one clock at a time");
}
const replayed = (file: string) =>
  instantOf(readFileSync(file, "utf8").trim(), file);

// Life's one clock: every read of "now" goes through `clock()`, so a test can stop it.
export const clock = () => {
  const replay = process.env.LIFE_REPLAY_CLOCK;
  if (typeof replay === "string" && replay !== "") {
    return new Date(replayed(replay));
  }
  return FROZEN === null ? new Date() : new Date(FROZEN);
};
/**
 * The Mac's real time in ms, a frozen copy's too: what timers, timeouts and files' times are measured on. The life's
 * "now" (what day it is in the memory) is `clock()`.
 */
export const realTime = () => Date.now();

export const SECOND = 1000;
export const MIN = 60 * SECOND;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
/** An instant in ms, as the ledgers write it. */
export const iso = (ms: number) => new Date(ms).toISOString();

/** The build number, the UTC build time as `YYYYMMDD.HHMM`: it only grows. */
export const buildNumber = () => {
  const now = clock().toISOString();
  return `${now.slice(0, 10).replaceAll("-", "")}.${now.slice(11, 16).replace(":", "")}`;
};

/** The day `days` before `today` (both `YYYY-MM-DD`). */
export const daysBefore = (today: string, days: number) => {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

/** "1 h 38 min", "12 min". */
export function minutes(ms: number) {
  const m = Math.round(ms / MIN);
  return m < 60
    ? `${m} min`
    : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

/** Whether this Life is a copy replayed (`LIFE_REPLAY_CLOCK`: a replay's second Life), its clock moving. */
export const isReplayedCopy = () => Boolean(process.env.LIFE_REPLAY_CLOCK);
/** A source read's end (exclusive): in a replayed copy never past its clock, its archive being today's; else as asked. */
export const readEndOf = (before?: Date) =>
  isReplayedCopy()
    ? new Date(
        Math.min(
          before?.getTime() ?? Number.POSITIVE_INFINITY,
          clock().getTime() + 1
        )
      )
    : before;
/**
 * Whether this Life is a copy measured, never his own: frozen (`LIFE_NOW`) or replayed
 * (`isReplayedCopy`). Nothing it does leaves the Mac or reaches his own Life.
 */
export const isMeasuredCopy = () =>
  Boolean(process.env.LIFE_NOW) || isReplayedCopy();

/** Order stored instants (any offset) by the moment they name, never as strings. */
export const byInstant = (a: string, b: string) =>
  Date.parse(a) - Date.parse(b);

/** Wait up to `ms` ms, resolving immediately if `signal` aborts (listener always cleaned up). */
export const abortableWait = (
  ms: number,
  signal?: AbortSignal
): Promise<void> =>
  ms <= 0 || signal?.aborted === true
    ? Promise.resolve()
    : new Promise((resolve) => {
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
