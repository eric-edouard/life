import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { latestAskedAtOf } from "../../agent-service-reads/thread-reads";
import { clock, iso, MIN } from "../../core/clock";
import { settings } from "../../core/settings";
import { localTime, time } from "../../memory/time/zone-store";
import { readCalendarEvents } from "../../sources/calendar/google-calendar-events";
import { voiceServerMissing } from "../../voice-server/voice-server-call";
import { whereAt } from "../../voice-server/voice-server-places";
import { readVoiceServerStatus } from "../../voice-server/voice-server-status";
import { newestTurn } from "../../voice-server/voice-store";

// What he is doing now, in place of fixed quiet hours (the v4 plan, verdict 12): one line from the signals Life has,
// for wherever Life chooses a moment (the gate first). Each signal read on its own; one that can't be read is left out,
// never guessed. iOS's own Focus holds an ordinary push, so the phone's Focus is the one signal for sleep and driving.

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
      e.start?.dateTime !== undefined &&
      e.start.dateTime !== "" &&
      e.end?.dateTime !== undefined &&
      e.end.dateTime !== "" &&
      e.extendedProperties?.private?.lifeOutput === undefined
  );
  const endIso = on?.end?.dateTime;
  const end =
    endIso !== undefined && endIso !== "" ? Date.parse(endIso) : undefined;
  return end !== undefined && Number.isFinite(end)
    ? { badUntil: end, line: `in a calendar event until ${time(iso(end))}` }
    : null;
}

/** Each phone's last report, when fresh: a Focus on, a call connected, on any of them. */
async function phoneSignals(now: Date): Promise<Signal[]> {
  const beats = ((await readVoiceServerStatus()).phoneHeartbeats ?? []).filter(
    (b) =>
      b.observedAt !== undefined &&
      b.observedAt !== null &&
      b.observedAt !== "" &&
      now.getTime() - Date.parse(b.observedAt) <= PHONE_FRESH
  );
  const badUntil = now.getTime() + READ_AGAIN;
  return [
    ...(beats.some((b) => b.focus === true)
      ? [
          {
            badUntil,
            line: "a Focus is on (asleep, driving or do not disturb)",
          },
        ]
      : []),
    ...(beats.some((b) => b.onCall === true)
      ? [{ badUntil, line: "on a phone call" }]
      : []),
  ];
}

/** Talking with someone: the pendant heard speech in the last minutes. */
async function talkingSignal(now: Date): Promise<Signal | null> {
  const at = await newestTurn();
  return at !== null &&
    at !== "" &&
    now.getTime() - Date.parse(at) <= TALKING_WITHIN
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

/** When he last asked Life from his phone (the newest thread entry), if within `APP_OPEN_WITHIN` of `now`; the agent service off or unread, none. */
function appOpenSinceOf(now = clock()) {
  const read = readAgentServiceStore(latestAskedAtOf, null);
  const at = read.state === "ok" ? read.value : null;
  return at !== null &&
    at !== "" &&
    now.getTime() - Date.parse(at) <= APP_OPEN_WITHIN
    ? at
    : undefined;
}

/**
 * What he is doing now (the owner state), the one bad-moment function: `line` for a model (the local time where he is,
 * Life's app open (`appOpenSinceOf`: free), then each signal that holds: a calendar event, a Focus, a call, talking,
 * just arrived or between places) and, when now is a bad moment, `badUntil`: in a calendar event until its end; a Focus,
 * a call or talking until read again in 15 minutes. Life's app open is never a bad moment; no fixed quiet hours. Never
 * throws: a signal that fails is left out.
 */
export async function ownerMomentNow(now = clock()) {
  const isVoice = (voiceServerMissing() ?? "") === "";
  const read = await Promise.allSettled([
    within(calendarSignal(now)),
    isVoice ? within(phoneSignals(now)) : Promise.resolve([]),
    isVoice ? within(talkingSignal(now)) : Promise.resolve(null),
    isVoice ? within(placeSignal(now)) : Promise.resolve(null),
  ]);
  const signals = read.flatMap((r) =>
    r.status === "fulfilled" && r.value !== null ? [r.value].flat() : []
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
  const bad = signals.flatMap((s) =>
    s.badUntil !== undefined && s.badUntil !== 0 ? [s.badUntil] : []
  );
  const hasAppOpen = appOpenSince !== undefined && appOpenSince !== "";
  const line = [
    `local time ${localTime(now.toISOString())}`,
    ...(hasAppOpen
      ? [`has Life's app open (asked Life at ${time(appOpenSince)}): free`]
      : []),
    ...signals.map((s) => s.line),
  ].join("; ");
  if (hasAppOpen) {
    return { appOpenSince, line };
  }
  return bad.length === 0 ? { line } : { badUntil: Math.max(...bad), line };
}
