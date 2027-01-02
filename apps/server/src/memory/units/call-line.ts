import { iso, SECOND } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import { time } from "../time/zone-store";

// A phone call's line in its chat and its span. A call has a second record when its reader gives `phoneCall.history`
// (WhatsApp's call history; null when the reader has one but it is missing): its span is then the records' shared part.

// ponytail: call durations keep their stored text; unify with minutes only with a hash migration.
const lengthOf = (seconds: number) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (seconds < 60) {
    return `${seconds} s`;
  }
  return h ? `${h} h ${m} min` : `${m} min`;
};

/**
 * The line Life writes for a phone call (`SourceEvent.phoneCall`), its text in its chat: its kind and span, so a model
 * reads what was said in the room against it, or that no one picked up. Its times make two calls' lines differ.
 */
export function storedCallLine(
  e: SourceEvent,
  supported?: ReturnType<typeof spanFrom>
) {
  const kind = e.phoneCall?.video === true ? "video call" : "audio call";
  const seconds = e.phoneCall?.seconds;
  if (seconds === undefined) {
    return `(${kind} from ${time(e.at)}, no end seen)`;
  }
  if (seconds === 0) {
    return `(${kind} at ${time(e.at)}, not picked up)`;
  }
  const span = supported ?? spanFrom(e.at, seconds);
  return `(${kind} ${time(span.at)}–${time(span.until)}, ${lengthOf(seconds)})`;
}

const spanFrom = (at: string, seconds: number) => ({
  at: iso(Date.parse(at)),
  until: iso(Date.parse(at) + seconds * SECOND),
});

/** Positive source windows used to exclude potential remote speech, even if the records disagree. */
export function callWindowsOf({ at, phoneCall }: SourceEvent) {
  let primary: ReturnType<typeof spanFrom> | undefined;
  if (
    phoneCall !== undefined &&
    typeof phoneCall.until === "string" &&
    phoneCall.until !== "" &&
    Date.parse(phoneCall.until) > Date.parse(at)
  ) {
    primary = {
      at: iso(Date.parse(at)),
      until: iso(Date.parse(phoneCall.until)),
    };
  } else if (typeof phoneCall?.seconds === "number" && phoneCall.seconds > 0) {
    primary = spanFrom(at, phoneCall.seconds);
  }
  const native =
    phoneCall?.history && phoneCall.history.seconds > 0
      ? spanFrom(phoneCall.history.at, phoneCall.history.seconds)
      : undefined;
  return [primary, native].filter((s): s is NonNullable<typeof s> =>
    Boolean(s)
  );
}

/** Whether a call event counts as answered evidence: picked up here or on another device (case call-answered-elsewhere); never missed, unended, or disputed between WhatsApp records. */
export const isAnsweredCall = ({ phoneCall: call }: SourceEvent) =>
  Boolean(call?.answeredElsewhere) ||
  (Boolean(call?.seconds) && call?.history?.seconds !== 0);

/** Exact cuts use the shared part of two agreeing records (a call with `phoneCall.history`: WhatsApp's). */
export function callSpanOf(e: SourceEvent) {
  const [first, second] = callWindowsOf(e);
  if (e.phoneCall?.history === undefined) {
    return first;
  }
  if (
    !(first && second) ||
    (["at", "until"] as const).some(
      (k) => Math.abs(Date.parse(first[k]) - Date.parse(second[k])) >= SECOND
    )
  ) {
    return undefined;
  }
  const at = first.at > second.at ? first.at : second.at;
  const until = first.until < second.until ? first.until : second.until;
  return at < until ? { at, until } : undefined;
}

export function callLine(e: SourceEvent, showWindow = true) {
  const call = e.phoneCall;
  if (!call) {
    return storedCallLine(e);
  }
  const kind = call.video ? "video call" : "audio call";
  // Its length is unknown here; its hash's line (`storedCallLine`) is unchanged: no day is read again.
  if (call.answeredElsewhere) {
    return `(${kind} at ${time(e.at)}, picked up on another device)`;
  }
  if (call.history === undefined) {
    return storedCallLine(e);
  }
  if (call.seconds === undefined) {
    return `(${kind}, timing unverified)`;
  }
  const { seconds } = call;
  const nativeSeconds = call.history?.seconds;
  const span = showWindow ? callSpanOf(e) : undefined;
  if (span || (seconds === 0 && nativeSeconds === 0)) {
    return storedCallLine(e, span);
  }
  if (nativeSeconds !== undefined && seconds > 0 !== nativeSeconds > 0) {
    return `(${kind}, outcome differs between WhatsApp records)`;
  }
  const timing =
    showWindow && call.history
      ? "differs between WhatsApp records"
      : "unverified";
  return `(${kind}${seconds > 0 ? `, ${lengthOf(seconds)}` : ""}, timing ${timing})`;
}
