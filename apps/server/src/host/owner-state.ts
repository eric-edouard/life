import { clock, daysBefore, iso, MIN } from "../core/clock";
import { settings } from "../core/settings";
import { instructionsNow, nightOf } from "../memory/instructions";
import { dayStart, localTime, time, wall, zoneNow } from "../memory/zones";
import { readCalendarEvents } from "../sources/google-calendar-events";
import {
  newestTurn,
  readVoiceServerStatus,
  whereAt,
} from "../sources/voice-server";
import { voiceServerMissing } from "../sources/voice-server-call";
import { readDesk } from "./desk-read";

// What he is doing now (the v4 plan, verdict 12): one line from the signals Life has, for wherever Life chooses a moment
// (the gate, the desk's background wakes). Each signal read on its own; one that can't be read is left out, never
// guessed. The phone's Focus is the signal for sleep and driving; with no fresh check-in, the night he named is the floor.

/** A phone's report older than this says nothing about now (the Mac's check-in wakes it every 15 minutes). */
const PHONE_FRESH = 20 * MIN;
/** Speech the pendant heard this recently: he is talking with someone. */
const TALKING_WITHIN = 5 * MIN;
/** A stay that began this recently: he has just arrived. */
const ARRIVED_WITHIN = 15 * MIN;
/** His last ask of Life this recently: Life's app is open in his hand, so now is free. */
const APP_OPEN_WITHIN = 2 * MIN;
/** A bad moment with no end of its own (a Focus, a call, talking) is read again after this long. */
const READ_AGAIN = 15 * MIN;
/** One signal waits this long at most: the gate has 10 seconds in all. */
const SIGNAL_MS = 4000;

/** One signal: its words for a model and, when it makes now a bad moment, until when (`badUntil`). */
interface Signal {
  badUntil?: number;
  line: string;
}

const within = <T>(p: Promise<T>) =>
  Promise.race([
    p,
    Bun.sleep(SIGNAL_MS).then(() => {
      throw new Error("late");
    }),
  ]);

/** A calendar event under way now, from his calendar Life is given (`appointmentsCalendar`), Life's own left out. */
async function calendarSignal(now: Date): Promise<Signal | null> {
  const cal = settings().appointmentsCalendar;
  if (!cal) {
    return null;
  }
  const events = await readCalendarEvents(
    cal.calendar,
    cal.account,
    now.toISOString(),
    iso(now.getTime() + MIN)
  );
  const on = events.find(
    (e) =>
      e.start?.dateTime &&
      e.end?.dateTime &&
      e.extendedProperties?.private?.lifeOutput === undefined
  );
  const end = on?.end?.dateTime ? Date.parse(on.end.dateTime) : undefined;
  return end
    ? { badUntil: end, line: `in a calendar event until ${time(iso(end))}` }
    : null;
}

/** The phone's last report, when fresh: a check-in (overriding his night), a Focus on, a call connected; else his night. */
async function phoneSignals(now: Date): Promise<Signal[]> {
  const beat = (await readVoiceServerStatus()).phoneHeartbeat;
  if (
    !beat?.observedAt ||
    now.getTime() - Date.parse(beat.observedAt) > PHONE_FRESH
  ) {
    return nightSignals(now);
  }
  const badUntil = now.getTime() + READ_AGAIN;
  return [
    ...(beat.focus
      ? [
          {
            badUntil,
            line: "a Focus is on (asleep, driving or do not disturb)",
          },
        ]
      : []),
    ...(beat.onCall ? [{ badUntil, line: "on a phone call" }] : []),
  ];
}

/** His night with no fresh check-in, when he named one (`nightOf`), where he is (`nightSignalOf`). */
const nightSignals = (now: Date) => {
  const night = nightOf(instructionsNow(now));
  const signal = night && nightSignalOf(now, night);
  return signal ? [signal] : [];
};

/**
 * Now inside his `night` (`HH:MM` to `HH:MM`, across midnight when `from` is later) in `zone`: a bad moment until it
 * ends; else none. Pure.
 */
export function nightSignalOf(
  now: Date,
  night: { from: string; to: string },
  zone = zoneNow()
): Signal | null {
  const { day, hms } = wall(now.toISOString(), zone);
  const hm = hms.slice(0, 5);
  const { from, to } = night;
  const isNight = from <= to ? hm >= from && hm < to : hm >= from || hm < to;
  const end = [day, daysBefore(day, -1)]
    .map((d) => dayStart(d, zone, to).getTime())
    .find((t) => t > now.getTime());
  return isNight && end
    ? {
        badUntil: end,
        line: `night hours (${from} to ${to}), no fresh phone check-in`,
      }
    : null;
}

/** Talking with someone: the pendant heard speech in the last minutes. */
async function talkingSignal(now: Date): Promise<Signal | null> {
  const at = await newestTurn();
  return at && now.getTime() - Date.parse(at) <= TALKING_WITHIN
    ? {
        badUntil: now.getTime() + READ_AGAIN,
        line: `talking with someone (speech heard at ${time(at)})`,
      }
    : null;
}

/** Just arrived somewhere, or between places (no stay now). */
async function placeSignal(now: Date): Promise<Signal | null> {
  const [stay] = await whereAt(now.toISOString());
  if (!stay) {
    return { line: "between places" };
  }
  return now.getTime() - Date.parse(stay.arrivedAt) <= ARRIVED_WITHIN
    ? { line: `just arrived somewhere (${time(stay.arrivedAt)})` }
    : null;
}

/** When he last asked Life from his phone (the newest thread entry), if within `APP_OPEN_WITHIN` of `now`; the desk off or unread, none. */
function appOpenSinceOf(now = clock()) {
  const read = readDesk(
    (db) =>
      db
        .query<{ at: string | null }, []>(
          "select max(asked_at) as at from thread_entry"
        )
        .get()?.at ?? null,
    null
  );
  const at = read.state === "ok" ? read.value : null;
  return at && now.getTime() - Date.parse(at) <= APP_OPEN_WITHIN
    ? at
    : undefined;
}

/**
 * What he is doing now (the owner state), the one bad-moment function: `line` for a model (the local time where he is,
 * Life's app open (`appOpenSinceOf`: free), then each signal that holds: a calendar event, a Focus, a call, talking,
 * just arrived or between places, his night with no fresh phone check-in) and, when now is a bad moment, `badUntil`: in
 * a calendar event or his night until its end; a Focus, a call or talking until read again in 15 minutes. Life's app
 * open is never a bad moment. Never throws: a signal that fails is left out.
 */
export async function ownerMomentNow(now = clock()) {
  const isVoice = !voiceServerMissing();
  const read = await Promise.allSettled([
    within(calendarSignal(now)),
    // A failing read of his night is left out like any signal.
    isVoice
      ? within(phoneSignals(now))
      : Promise.resolve().then(() => nightSignals(now)),
    isVoice ? within(talkingSignal(now)) : Promise.resolve(null),
    isVoice ? within(placeSignal(now)) : Promise.resolve(null),
  ]);
  const signals = read.flatMap((r) =>
    r.status === "fulfilled" && r.value ? [r.value].flat() : []
  );
  const open = appOpenSinceOf(now);
  return ownerMomentOf(signals, now, open);
}

/** The owner moment from its read `signals` (pure): see `ownerMomentNow`. */
export function ownerMomentOf(
  signals: readonly Signal[],
  now: Date,
  appOpenSince?: string
): { appOpenSince?: string; badUntil?: number; line: string } {
  const bad = signals.flatMap((s) => (s.badUntil ? [s.badUntil] : []));
  const line = [
    `local time ${localTime(now.toISOString())}`,
    ...(appOpenSince
      ? [`has Life's app open (asked Life at ${time(appOpenSince)}): free`]
      : []),
    ...signals.map((s) => s.line),
  ].join("; ");
  if (appOpenSince) {
    return { appOpenSince, line };
  }
  return bad.length === 0 ? { line } : { badUntil: Math.max(...bad), line };
}
