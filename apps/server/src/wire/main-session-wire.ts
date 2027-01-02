import type { UsageLimitProvider } from "../core/agent-providers";
import { clock, daysBefore } from "../core/clock";
import { isTimeZone } from "../core/time-zone";
import type {
  FailureAction,
  UsageLimitWindow,
  UsageStatusContext,
} from "./main-session/failure-presentation";
import {
  presentThreadFailureWithFormatter,
  presentWorkerLimitFailureWithFormatter,
} from "./main-session/failure-presentation";

// The main session's wire (Ask Life, his decisions of 21 Nov 2026; Life v4): what his app sends it, the lines it streams
// back and the answer it ends on: Markdown with Life's own blocks (`answer-blocks.ts`). Read by the agent service
// (`agent-service/main-session/main-session.ts`) and the connector alike.

export type {
  PrePromptRefusal,
  PrePromptRefusalReason,
} from "../core/pre-prompt-refusal";

/** What his tap on a "Hey Life" bubble's Send hears when that wake is already an entry (an earlier tap, or the spoken ask). */
export const WAKE_ALREADY_ASKED = "Life already has this request.";

/** What he sees when "Hey Life" was heard and the speaker explicitly cancelled or withdrew the request in speech. */
export const SPOKEN_CANCELLED = "Hey Life was heard, but you cancelled it.";

/** What he sees when "Hey Life" was heard with no actual request or intent for Life. */
export const SPOKEN_NO_REQUEST =
  "Hey Life was heard, with no request for Life.";

/** What his tap in a notification hears when that question no longer waits for it. */
export const QUESTION_CLOSED = "That question is closed.";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const localWallOf = (
  ms: number,
  timeZone: string
): { day: string; hm: string } => {
  const formatted = new Intl.DateTimeFormat("sv-SE", {
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    month: "2-digit",
    timeZone,
    year: "numeric",
  }).format(new Date(ms));
  return { day: formatted.slice(0, 10), hm: formatted.slice(11, 16) };
};

/** Clear local day and 24-hour time for a reset instant (handles midnight crossings and multi-day windows). */
export function formatLocalReset(
  iso: string | undefined,
  timeZone: string,
  now = clock()
): string | undefined {
  if (iso === undefined) {
    return undefined;
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return undefined;
  }
  const zone = isTimeZone(timeZone)
    ? timeZone
    : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const target = localWallOf(ms, zone);
  const current = localWallOf(now.getTime(), zone);
  if (target.day === current.day) {
    return `today at ${target.hm}`;
  }
  const tomorrow = daysBefore(current.day, -1);
  if (target.day === tomorrow) {
    return `tomorrow at ${target.hm}`;
  }
  const monthIndex = Number(target.day.slice(5, 7)) - 1;
  const dayNum = Number(target.day.slice(8, 10));
  const datePart = `${MONTHS[monthIndex] ?? target.day.slice(5, 7)} ${dayNum}`;
  if (target.day > tomorrow && target.day <= daysBefore(current.day, -6)) {
    const weekday = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
    }).format(new Date(`${target.day}T12:00:00Z`));
    return `${weekday}, ${datePart} at ${target.hm}`;
  }
  return `${datePart} at ${target.hm}`;
}

/**
 * Projects a stored `thread_entry.error` (plain string or structured `StoredFailure`) into user-facing text and
 * Continue availability, rechecked against current time, account changes and backup availability.
 */
export function presentThreadFailure(
  raw: string | null | undefined,
  ctx: UsageStatusContext
):
  | {
      action?: FailureAction;
      canContinue: boolean;
      isBlocked: boolean;
      text: string;
    }
  | undefined {
  return presentThreadFailureWithFormatter(raw, ctx, formatLocalReset);
}

/** User-facing line when a worker stops on a provider usage limit (verified plan window or unknown throttle). */
export function presentWorkerLimitFailure(
  input: {
    limit?: UsageLimitWindow;
    provider: UsageLimitProvider;
    resetAt?: string;
  },
  ctx: { now?: Date; timeZoneOf: (iso: string) => string }
): string {
  return presentWorkerLimitFailureWithFormatter(input, ctx, formatLocalReset);
}

export {
  COULD_NOT_FINISH,
  CUT_BY_RESTART,
  encodeStoredFailure,
  FAILURE_ACTIONS,
  isActiveReset,
  isInterrupted,
  isProviderFailure,
  NO_ANSWER,
  parseStoredFailure,
  presentPrePromptRefusal,
  PROVIDER_FAILURE,
  RUN_FAILURE,
  type StoredFailure,
  type UsageStatusContext,
  usageWindowLabelOf,
  VOICE_REFUSAL,
  type VoiceRefusal,
  voiceRefusalOf,
} from "./main-session/failure-presentation";
export {
  AskFile,
  ConfirmVoice,
  HANDED_KINDS,
  type HandedKind,
  HeldRing,
  hisOwnWordsOf,
  isAskOf,
  MainSessionAsk,
  MainSessionAskFields,
  MainSessionScreen,
  ownerPressWordsOf,
  PENDANT_PAUSED,
  PHONE_CHANGE_KEYS,
  PHONE_CHANGE_VALUES,
  PhoneRinging,
  PressTurns,
  ReminderAnswer,
  stoppedOutcomeOf,
} from "./main-session/ask-wire";
export {
  ASSISTANT_ASK_HEADER,
  confirmedChangesOf,
  errorAnswerOf,
  IN_APP_HEADER,
  MAIN_SESSION_ACT_KINDS,
  MAIN_SESSION_LINE_KINDS,
  type MainSessionAct,
  type MainSessionAnswer,
  type MainSessionLine,
  receiptOf,
  receiptOfStored,
  remindersOfActs,
  startsLiveVoiceOfStored,
} from "./main-session/acts-and-lines-wire";
