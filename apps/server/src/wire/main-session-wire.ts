import { z } from "zod";

import type { UsageLimitProvider } from "../core/agent-providers";
import {
  driverOfProviderName,
  UNKNOWN_PROVIDER_NAME,
  USAGE_LIMIT_PROVIDERS,
} from "../core/agent-providers";
import { clock, daysBefore } from "../core/clock";
import type { PrePromptRefusal } from "../core/pre-prompt-refusal";
import { PRE_PROMPT_REFUSAL_REASONS } from "../core/pre-prompt-refusal";
import { isTimeZone } from "../core/time-zone";
import type { BlockKind } from "./answer-blocks";
import { MatterId } from "./matter-id";

// The main session's wire (Ask Life, his decisions of 21 Nov 2026; Life v4): what his app sends it, the lines it streams
// back and the answer it ends on: Markdown with Life's own blocks (`answer-blocks.ts`). Read by the agent service
// (`agent-service/main-session/main-session.ts`) and the connector alike.

/**
 * What is on his screen, as refs (never pixels): the tab, the thing open, up to 20 refs in view, and the open thing's
 * title when he told Life about it (`title`: his words then read "About <title>: …", the title never his words).
 */
export const MainSessionScreen = z
  .object({
    open: z.string().min(1).max(200).optional(),
    tab: z.string().min(1).max(40).optional(),
    title: z.string().min(1).max(500).optional(),
    visible: z.array(z.string().min(1).max(200)).max(20).optional(),
  })
  .strict();
export type MainSessionScreen = z.infer<typeof MainSessionScreen>;

/**
 * His own words of an ask: what he typed, without the "About <title>: " his phone puts before them when he tells Life
 * about the open thing (`screen.title`; his pick of 30 Nov 2026), so the title never passes as his words (#2329). With
 * no title, his words as sent: an ask of his own may start with "About" while a card is open.
 */
export function hisOwnWordsOf(ask: Pick<MainSessionAsk, "screen" | "words">) {
  const words = ask.words ?? "";
  const about = ask.screen?.title && `About ${ask.screen.title}`;
  if (!about) {
    return words;
  }
  if (words === about) {
    return "";
  }
  return words.startsWith(`${about}: `) ? words.slice(about.length + 2) : words;
}

/**
 * What changed on his phone since his last ask, each named from one closed list: a permission's state (`location`,
 * `notifications`, `microphone`, `bluetooth`, `apple_health`) or a screen he opened (`opened`). His phone keeps one per key, the latest. Data for the main session's prompt only: never his words,
 * never a turn of its own, never stored.
 * Privacy: goes to the model provider he chose with his next ask, like his screen's refs (SECURITY.md, "What leaves the
 * Mac"); nothing else.
 */
export const PHONE_CHANGE_KEYS = [
  "location",
  "notifications",
  "microphone",
  "bluetooth",
  "apple_health",
  "opened",
] as const;
/** Every value a phone change can take, for any key: a permission's state or a screen's name. */
export const PHONE_CHANGE_VALUES = [
  "allowed",
  "asked",
  "not asked",
  "half",
  "quiet",
  "while open",
  "approximate",
  "off",
  "settings",
  "connection",
  "diagnostics",
  "profile",
  "pendant",
] as const;
const PhoneChange = z
  .object({
    at: z.iso.datetime(),
    key: z.enum(PHONE_CHANGE_KEYS),
    value: z.enum(PHONE_CHANGE_VALUES),
  })
  .strict();
export type PhoneChange = z.infer<typeof PhoneChange>;
/**
 * His phone's changes as the main session gets them: one this Life doesn't name (an older or newer phone's key or
 * value) is dropped, never his ask. At most 20 come.
 */
const PhoneChanges = z
  .array(z.unknown())
  .max(20)
  .transform((changes) =>
    changes.flatMap((change) => {
      const known = PhoneChange.safeParse(change);
      return known.success ? [known.data] : [];
    })
  );

/** What his tap on a "Hey Life" bubble's Send hears when that wake is already an entry (an earlier tap, or the spoken ask). */
export const WAKE_ALREADY_ASKED = "Life already has this request.";

/** What he sees when "Hey Life" was heard and the speaker explicitly cancelled or withdrew the request in speech. */
export const SPOKEN_CANCELLED = "Hey Life was heard, but you cancelled it.";

/** What he sees when "Hey Life" was heard with no actual request or intent for Life. */
export const SPOKEN_NO_REQUEST =
  "Hey Life was heard, with no request for Life.";

/** What his tap in a notification hears when that question no longer waits for it. */
export const QUESTION_CLOSED = "That question is closed.";

/** What he sees when an ask's turn ended before its answer because its runtime failed. */
export const COULD_NOT_FINISH =
  "Life was interrupted. Continue to check what finished.";
export const NO_ANSWER =
  "Life ended without an answer. Continue to pick up here.";
export const PROVIDER_FAILURE = {
  provider:
    "The AI provider didn’t answer. Check your account on your computer under AI accounts before continuing.",
  usage_limit:
    "Your AI provider limited this request. Wait a moment, then continue, or check AI accounts on your computer.",
  transport_error:
    "The connection to the AI provider was interrupted. Check your computer’s internet connection, then continue.",
  permission_error:
    "The AI provider denied access. Check this account under AI accounts on your computer.",
  validation_error:
    "The AI provider rejected this request. Check the model in Settings › AI usage or rephrase the request.",
};
/** What entries stored before 2 Jan 2027 say for `permission_error`: still that failure, still offering Continue. */
const STORED_PERMISSION_ERROR =
  "The AI provider denied access. Check your sign-in and permissions under AI accounts on your computer.";
export const RUN_FAILURE = {
  ...PROVIDER_FAILURE,
  stream:
    "Life lost the connection to the reply. Continue to check what finished.",
  host: "Life’s agent server stopped. Continue once it’s back.",
};
/** What he sees when a restart cut the turn on his ask: never asked again on its own, its acts could run twice. */
export const CUT_BY_RESTART = "Life restarted before it finished this.";

export type { UsageLimitProvider } from "../core/agent-providers";
export type UsageWindowKind = "session" | "weekly" | "monthly" | "other";

/** Shape of a verified T3 usage window (`UsageWindow` in `agent-choices.ts`), kept structural for wire purity. */
export interface UsageLimitWindow {
  kind: UsageWindowKind;
  resetsAt: string;
  windowDurationMins?: number;
}

const StoredUsageWindow = z
  .object({
    kind: z.enum(["session", "weekly", "monthly", "other"]),
    resetsAt: z.iso.datetime({ offset: true }),
    windowDurationMins: z.number().int().positive().optional(),
  })
  .strict();

export type {
  PrePromptRefusal,
  PrePromptRefusalReason,
} from "../core/pre-prompt-refusal";

export const FAILURE_ACTIONS = [
  "open_agents_settings",
  "open_ai_accounts",
  "set_up_ai",
  "sign_in_on_computer",
] as const;
export type FailureAction = (typeof FAILURE_ACTIONS)[number];

const UsageLimitStoredFailure = z
  .object({
    failure: z.literal("usage_limit"),
    instanceId: z.string().min(1).optional(),
    limit: StoredUsageWindow.optional(),
    provider: z.enum(USAGE_LIMIT_PROVIDERS),
    resetAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

const PrePromptRefusalStoredFailure = z
  .object({
    failure: z.literal("pre_prompt_refusal"),
    model: z.string().min(1).max(200).optional(),
    program: z.string().min(1).max(200).optional(),
    reason: z.enum(PRE_PROMPT_REFUSAL_REASONS),
  })
  .strict();

/** Structured failure identity kept in `thread_entry.error` so Continue, receipts and diagnostics never depend on wording. */
const StoredFailure = z.discriminatedUnion("failure", [
  UsageLimitStoredFailure,
  PrePromptRefusalStoredFailure,
]);
export type StoredFailure = z.infer<typeof StoredFailure>;

export const encodeStoredFailure = (failure: StoredFailure): string =>
  JSON.stringify(failure);

/** Decodes a structured failure from `thread_entry.error`; undefined for plain-text errors (never parses prose). */
export function parseStoredFailure(
  raw: string | null | undefined
): StoredFailure | undefined {
  if (raw === null || raw === undefined || raw === "" || !raw.startsWith("{")) {
    return undefined;
  }
  try {
    const parsed = StoredFailure.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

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

/** Whether a structured reset timestamp is valid and still in the future. */
export const isActiveReset = (
  iso: string | undefined,
  now = clock()
): boolean => {
  if (iso === undefined) {
    return false;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms > now.getTime();
};

/** Human label for a verified T3 usage window (five-hour, weekly, monthly, or other supported duration). */
export function usageWindowLabelOf(limit: UsageLimitWindow): string {
  if (limit.kind === "weekly") {
    return "weekly limit";
  }
  if (limit.kind === "monthly") {
    return "monthly limit";
  }
  const mins = limit.windowDurationMins;
  if (mins !== undefined && mins > 0) {
    if (mins % (24 * 60) === 0) {
      const days = mins / (24 * 60);
      if (days === 7) return "weekly limit";
      if (days === 1) return "daily limit";
      return `${days}-day limit`;
    }
    if (mins % 60 === 0) {
      return `${mins / 60}-hour limit`;
    }
    return `${mins}-minute limit`;
  }
  return limit.kind === "session" ? "session limit" : "usage limit";
}

const providerSubjectOf = (provider: UsageLimitProvider): string =>
  provider === UNKNOWN_PROVIDER_NAME ? "Your AI provider" : provider;

/** Live read-only context used to recheck whether a stored limit still blocks Continue. */
export interface UsageStatusContext {
  canSwitchBackup?: boolean;
  choices?: {
    accounts?: readonly { instanceId: string; limit?: UsageLimitWindow }[];
    backup?: { instanceId: string; model?: string | null } | null;
    instances: readonly { driver: string; instanceId: string; label: string }[];
  };
  currentInstanceId?: string;
  now?: Date;
  timeZoneOf: (iso: string) => string;
}

const isInstanceLimited = (
  choices: UsageStatusContext["choices"],
  instanceId: string,
  now: Date
): boolean => {
  const limit = choices?.accounts?.find(
    (a) => a.instanceId === instanceId
  )?.limit;
  return isActiveReset(limit?.resetsAt, now);
};

const hasAvailableBackup = (
  stored: z.infer<typeof UsageLimitStoredFailure>,
  ctx: UsageStatusContext,
  now: Date
): boolean => {
  if (ctx.canSwitchBackup === false) {
    return false;
  }
  const backup = ctx.choices?.backup;
  if (!backup) {
    return false;
  }
  const backupInstance = ctx.choices?.instances.find(
    (i) => i.instanceId === backup.instanceId
  );
  if (!backupInstance) {
    return false;
  }
  const failedId = stored.instanceId ?? ctx.currentInstanceId;
  if (failedId !== undefined) {
    if (backup.instanceId === failedId) {
      return false;
    }
  } else {
    const failedDriver = driverOfProviderName(stored.provider);
    if (failedDriver !== undefined && backupInstance.driver === failedDriver) {
      return false;
    }
  }
  return !isInstanceLimited(ctx.choices, backup.instanceId, now);
};

/** Owner-facing copy, action and resumability for a classified pre-prompt refusal. */
export function presentPrePromptRefusal(refusal: PrePromptRefusal): {
  action?: FailureAction;
  canContinue: boolean;
  isBlocked: boolean;
  text: string;
} {
  const program =
    refusal.program !== undefined && refusal.program !== ""
      ? refusal.program
      : "Your AI account";
  switch (refusal.reason) {
    case "signed_out":
      return {
        action: "sign_in_on_computer",
        canContinue: false,
        isBlocked: false,
        text: `On your computer, open Life’s menu and choose AI accounts. Sign in to ${program}, then ask again.`,
      };
    case "no_agent_choice":
      return {
        action: "open_agents_settings",
        canContinue: false,
        isBlocked: false,
        text: "Choose an AI account for Ask Life.",
      };
    case "memory_only":
      return {
        action: "open_agents_settings",
        canContinue: false,
        isBlocked: false,
        text: "DeepSeek covers memory only. Choose an account for Ask Life.",
      };
    case "account_mismatch":
      return {
        action: "open_agents_settings",
        canContinue: false,
        isBlocked: false,
        text: "Ask Life is set to a different account than this session. Choose one in Settings › AI usage.",
      };
    case "model_unavailable":
      return {
        action: "open_agents_settings",
        canContinue: false,
        isBlocked: false,
        text:
          refusal.model !== undefined && refusal.model !== ""
            ? `${program} no longer offers ${refusal.model}. Pick another model.`
            : `${program} has no available model right now. Pick another model.`,
      };
    case "account_unavailable":
      return {
        action: "open_ai_accounts",
        canContinue: false,
        isBlocked: false,
        text: `${program} isn't available on your computer now.`,
      };
    case "model_paused":
      return {
        action: "open_agents_settings",
        canContinue: true,
        isBlocked: false,
        text: `${refusal.model ?? "Your model"} may now keep a copy. Life stopped using it.`,
      };
    case "check_unavailable":
      return {
        canContinue: true,
        isBlocked: false,
        text: "Life couldn't check your AI account. Try again in a moment.",
      };
    case "missing_host_hooks":
      return {
        action: "open_ai_accounts",
        canContinue: false,
        isBlocked: false,
        text: `Life can't run safely on ${program} right now.`,
      };
    case "isolated_unavailable":
      return {
        action: "open_agents_settings",
        canContinue: false,
        isBlocked: false,
        text: "This can't run in Isolated mode right now. Choose a supported OpenRouter model or switch to Full Access in Settings.",
      };
    case "previous_work_unconfirmed":
      return {
        canContinue: true,
        isBlocked: false,
        text: "Life couldn't confirm that earlier work on this finished. Check the computer where it ran, or start a new request.",
      };
    default: {
      const unreachable: never = refusal.reason;
      throw new Error(
        `Unhandled pre-prompt refusal reason: ${String(unreachable)}`
      );
    }
  }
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
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const stored = parseStoredFailure(raw);
  if (!stored) {
    return {
      canContinue: isInterrupted(raw),
      isBlocked: false,
      text:
        raw === STORED_PERMISSION_ERROR
          ? PROVIDER_FAILURE.permission_error
          : raw,
    };
  }
  if (stored.failure === "pre_prompt_refusal") {
    return presentPrePromptRefusal(stored);
  }
  const now = ctx.now ?? clock();
  const who = providerSubjectOf(stored.provider);
  const accountChanged =
    stored.instanceId !== undefined &&
    ctx.currentInstanceId !== undefined &&
    ctx.currentInstanceId !== stored.instanceId &&
    !isInstanceLimited(ctx.choices, ctx.currentInstanceId, now);

  if (stored.limit) {
    const label = usageWindowLabelOf(stored.limit);
    const until = formatLocalReset(
      stored.limit.resetsAt,
      ctx.timeZoneOf(stored.limit.resetsAt),
      now
    );
    const base =
      until !== undefined
        ? `${who} reached its ${label} until ${until}.`
        : `${who} reached its ${label}.`;
    if (isActiveReset(stored.limit.resetsAt, now)) {
      if (hasAvailableBackup(stored, ctx, now)) {
        return {
          canContinue: true,
          isBlocked: false,
          text: `${base} Continue to try your backup, or wait for it to reset.`,
        };
      }
      if (accountChanged) {
        return {
          canContinue: true,
          isBlocked: false,
          text: `${base} Continue to try your current account.`,
        };
      }
      return {
        canContinue: false,
        isBlocked: true,
        text: `${base} Wait for it to reset, or choose a backup in AI accounts on your computer.`,
      };
    }
    return {
      canContinue: true,
      isBlocked: false,
      text: `${base} Continue to try again.`,
    };
  }

  if (stored.resetAt !== undefined) {
    const until = formatLocalReset(
      stored.resetAt,
      ctx.timeZoneOf(stored.resetAt),
      now
    );
    const base =
      until !== undefined
        ? `${who} limited this request until ${until}.`
        : `${who} limited this request.`;
    if (isActiveReset(stored.resetAt, now) && !accountChanged) {
      return {
        canContinue: false,
        isBlocked: true,
        text: `${base} Try again after that, or check AI accounts on your computer.`,
      };
    }
    return {
      canContinue: true,
      isBlocked: false,
      text: `${base} Continue to try again.`,
    };
  }

  return {
    canContinue: true,
    isBlocked: false,
    text: `${who} limited this request. Wait a moment, then continue, or check AI accounts on your computer.`,
  };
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
  const now = ctx.now ?? clock();
  const who = providerSubjectOf(input.provider);
  if (input.limit) {
    const label = usageWindowLabelOf(input.limit);
    const until = formatLocalReset(
      input.limit.resetsAt,
      ctx.timeZoneOf(input.limit.resetsAt),
      now
    );
    const base =
      until !== undefined
        ? `${who} reached its ${label} until ${until}.`
        : `${who} reached its ${label}.`;
    return `${base} Wait for it to reset, or choose a backup in AI accounts on your computer.`;
  }
  if (input.resetAt !== undefined) {
    const until = formatLocalReset(
      input.resetAt,
      ctx.timeZoneOf(input.resetAt),
      now
    );
    const base =
      until !== undefined
        ? `${who} limited this request until ${until}.`
        : `${who} limited this request.`;
    return `${base} Try again after that, or check AI accounts on your computer.`;
  }
  return `${who} limited this request. Wait a moment, or check AI accounts on your computer.`;
}

/** Whether an ask ended with an AI provider failure (from `main-turn-end.ts` / `PROVIDER_FAILURE` / `StoredFailure`). */
export const isProviderFailure = (error: string | null | undefined): boolean =>
  error !== null &&
  error !== undefined &&
  error !== "" &&
  (error === STORED_PERMISSION_ERROR ||
    Object.values(PROVIDER_FAILURE).includes(error) ||
    parseStoredFailure(error) !== undefined);

/** Whether an ask that ended with `error` was interrupted while it worked: his phone offers Continue (`MainSessionAsk.continues`), never the same words again. */
export const isInterrupted = (error: string | null | undefined): boolean => {
  if (error === null || error === undefined || error === "") {
    return false;
  }
  const stored = parseStoredFailure(error);
  if (stored !== undefined) {
    return (
      stored.failure === "usage_limit" ||
      stored.reason === "check_unavailable" ||
      stored.reason === "model_paused" ||
      stored.reason === "previous_work_unconfirmed"
    );
  }
  return (
    error === COULD_NOT_FINISH ||
    error === CUT_BY_RESTART ||
    error === NO_ANSWER ||
    error === STORED_PERMISSION_ERROR ||
    Object.values(RUN_FAILURE).includes(error)
  );
};

/**
 * A file he attached to his ask: `id`, what the connector's upload answered (`file_` and the bytes' sha256, so the
 * same bytes are one file), with its `name` and `type` (mime) as his phone gave them; each ask keeps its own.
 */
export const AskFile = z
  .object({
    id: z.string().regex(/^file_[0-9a-f]{64}$/),
    name: z.string().trim().min(1).max(255),
    type: z
      .string()
      .regex(/^[a-z]+\/[a-z0-9.+-]+$/i)
      .max(100),
  })
  .strict();
export type AskFile = z.infer<typeof AskFile>;

/** Whether an ask is one he asks (his words, files or pendant press), not his Stop, a reaction or his presence. */
export const isAskOf = (a: {
  files?: unknown[];
  press?: unknown;
  words?: string;
}) => a.press !== undefined || Boolean(a.words) || Boolean(a.files?.length);

export const PressTurns = z.array(
  z.strictObject({
    text: z.string().trim().min(1),
    who: z.enum(["owner", "other", "unsure"]),
  })
);

const PendantPress = z
  .strictObject({
    at: z.iso.datetime({ offset: true }),
    id: z.string().min(1).max(120),
    /** The pendant was paused at the press: nothing was heard. Never sent when the phone doesn't know. */
    isPaused: z.literal(true).optional(),
    turns: PressTurns.max(128).refine(
      (turns) => turns.map((t) => t.text).join(" ").length <= 8000
    ),
  })
  .refine((p) => p.isPaused === undefined || p.turns.length === 0, {
    message: "A press on a paused pendant heard nothing.",
  });

/** How a press on a paused pendant ends when his instruction needed sound: said, never a failure. */
export const PENDANT_PAUSED =
  "Your pendant is paused, so Life didn’t hear you.";

export const ownerPressWordsOf = (turns: z.infer<typeof PressTurns>) =>
  turns
    .filter((t) => t.who === "owner")
    .map((t) => t.text)
    .join(" ");

/** A reaction: one emoji. */
const Reaction = z.string().min(1).max(16);

/** A ring his phone has set: its reminder at that revision and when it sounds (`PhoneRing`); `repeat`: every time from then on. */
export const HeldRing = z.strictObject({
  /** Set as an alarm, not a notification. */
  alarm: z.literal(true).optional(),
  at: z.iso.datetime({ offset: true }),
  id: z.string().min(1).max(40),
  repeat: z.literal(true).optional(),
  revision: z.number().int().min(1),
  /** Set by his wall clock, as `PhoneRing.wall`: it follows him to a new zone. */
  wall: z.string().max(16).optional(),
});

export type HeldRing = z.infer<typeof HeldRing>;

/** A phone asking what to ring by itself: whether it may show notifications, and, once it has set them, what it holds. */
export const PhoneRinging = z.strictObject({
  held: z.array(HeldRing).max(64).optional(),
  /** Whether he refused Life's alarms; left out: iOS hasn't asked him. */
  isAlarmRefused: z.boolean().optional(),
  isAllowed: z.boolean(),
  /** Its push token, so a ring it holds is not pushed to it. */
  pushToken: z.string().max(512).optional(),
});
export type PhoneRinging = z.infer<typeof PhoneRinging>;

/** His tap on a reminder: Done or Later on its ring, Stop, or Undo of the newest of these or of his change. It names the reminder as his phone showed it, so a repeat or a late tap changes nothing else. */
export const ReminderAnswer = z
  .strictObject({
    answer: z.enum(["done", "later", "stop", "undo"]),
    /** The answer an Undo saw, as its reminder gives it: a newer one is never taken back. With a Later: when he said it. */
    answeredAt: z.iso.datetime({ offset: true }).optional(),
    /** When a Later rings again, or `minutes` from now; neither: an hour. */
    at: z.iso.datetime({ offset: true }).optional(),
    /** The time the ring was for, when his phone rang it by itself: Life may not have rung it yet, its `ring` unknown. */
    due: z.iso.datetime({ offset: true }).optional(),
    id: z.string().min(1).max(40),
    minutes: z.number().int().min(1).optional(),
    revision: z.number().int().min(1),
    /** Its newest ring; 0: it never rang. */
    ring: z.number().int().min(0),
  })
  .refine(
    (r) =>
      (r.at === undefined && r.minutes === undefined) ||
      (r.answer === "later" && (r.at === undefined || r.minutes === undefined)),
    "`at` or `minutes`, one of them, goes with `later` alone"
  )
  .refine(
    (r) => r.due === undefined || r.answer === "done" || r.answer === "later",
    "`due` goes with `done` and `later`"
  )
  .refine(
    (r) =>
      r.answeredAt === undefined || r.answer === "undo" || r.answer === "later",
    "`answeredAt` goes with `undo` and `later`"
  );
export type ReminderAnswer = z.infer<typeof ReminderAnswer>;

/** The kinds of work the main session hands to an agent (`forward_owner_ask_to_agent`). */
export const HANDED_KINDS = [
  "booking",
  "lookup",
  "other",
  "redraft",
  "reply",
  "research",
] as const;
/** ... and `project`, a retired one-off project's handed work (#2443), still read from older rows. */
export type HandedKind = (typeof HANDED_KINDS)[number] | "project";

const STOPPED_OUTCOME: Record<HandedKind, string> = {
  booking: "Stopped, nothing booked",
  lookup: "Stopped",
  other: "Stopped",
  project: "Stopped",
  redraft: "Stopped, nothing sent",
  reply: "Stopped, nothing sent",
  research: "Stopped",
};

/** Plain outcome line shown on a handed-work row once his Undo stopped it. */
export const stoppedOutcomeOf = (kind: HandedKind): string =>
  STOPPED_OUTCOME[kind];

/** His Undo on one handed work row: its thread entry and kind. */
export const HandedStop = z.strictObject({
  entry: z.number().int().min(1),
  kind: z.enum([...HANDED_KINDS, "project"]),
});
export type HandedStop = z.infer<typeof HandedStop>;

/** His "That was me" on a "Hey Life" Life refused for its voice: the refused thread entry and the clip he heard, in seconds of its recording. */
export const ConfirmVoice = z.strictObject({
  end: z.number().positive(),
  entry: z.number().int().min(1),
  start: z.number().min(0),
});
export type ConfirmVoice = z.infer<typeof ConfirmVoice>;

/**
 * His ask (`MainSessionAskFields`, its fields; `MainSessionAsk`, checked whole): his words, the files he attached (`files`, with his words or alone), his screen, the catalog version his phone draws, and the key that makes a retry ask once; `tap`: his words are what he tapped (a quick edit's label, an offer), so a redraft on them is `edit:tap` (a question's answer goes without it, under the question's own key, `questionAskKeyOf`); with his words or files, `phoneChanges`, `wroteAt` (when he wrote them, his phone's clock: words sent late, offline) and `matter` (the matter open on his screen, carried alongside words and files into Ask Life) and `continues` (the entry of an interrupted ask his Continue takes up: his new words, never a replay). `siri`: Siri handed these words over (his phone's intent, on his unlocked iPhone), so they go with a key and nothing else; they are his ask like any. Or, with
 * no words: `stop` (the ask its `key` names cancelled, or with `handed` one handed work by entry and kind stopped; refused without one), `react` (his reaction to one of Life's entries, null to take it off: kept
 * on it, one at a time, never his word for an act, and it starts no turn), `opened` (his phone's app opened on the thread, alone: Life may say its first message), `reminder` (his tap on a reminder, alone), `confirmVoice` (his "That was me" on a refused wake, alone), or nothing (foreground or composing: prepare T3 without a turn).
 */
export const MainSessionAskFields = z
  .object({
    /** Only with `stop: true` and `wakeStart`: why the wake was cancelled (`spoken_cancelled` surfaces a calm thread note). */
    cancelReason: z.literal("spoken_cancelled").optional(),
    /** Only with a "Hey Life" wake's words: he explicitly tapped Send on the preview, so no intent screening is needed. */
    byTap: z.literal(true).optional(),
    catalog: z.number().int().min(1).optional(),
    /** Only with a "Hey Life" wake's words: his request ended for good because he turned to something else, so its message card waits for his Send. */
    closed: z.literal(true).optional(),
    confirmVoice: ConfirmVoice.optional(),
    continues: z.number().int().min(1).optional(),
    files: z.array(AskFile).min(1).optional(),
    /** His tap on an answer to Life's question in a notification, under that question's key: nobody watches the chat, so its ending always owes his phone a push, and a question that no longer waits refuses it. */
    fromNotification: z.literal(true).optional(),
    /** Only with `stop: true`: stops the handed work named by entry and kind (his Undo on an under-way row). */
    handed: HandedStop.optional(),
    /** How he entered his words: typed on keyboard, dictated via speech-to-text, or heard in a live voice conversation (omitted when unknown or from another surface). */
    input: z.enum(["typed", "dictated", "live"]).optional(),
    /** Only with a "Hey Life" wake's words: some kept words after his confirmed greeting were not in a turn confirmed as his voice, so its message card waits for his Send. */
    isPartlyUnconfirmed: z.literal(true).optional(),
    key: z.string().min(1).max(200).optional(),
    matter: MatterId.optional(),
    opened: z.literal(true).optional(),
    phoneChanges: PhoneChanges.optional(),
    press: PendantPress.optional(),
    react: z
      .object({ entry: z.number().int().min(1), with: Reaction.nullable() })
      .strict()
      .optional(),
    reminder: ReminderAnswer.optional(),
    /** Only with `input: "live"`: what the voice that heard him took his words to mean. Data for Life, never his words. */
    reading: z.string().trim().min(1).max(8000).optional(),
    ringing: PhoneRinging.optional(),
    screen: MainSessionScreen.optional(),
    siri: z.literal(true).optional(),
    /** Captured audio start of a tapped or verified "Hey Life" ask (may precede `wakeStart` by pre-roll); only with `wakeStart`. Over `WAKE_TOLERANCE_MS` after it, the ask is a follow-up of that wake. */
    speechStart: z.iso
      .datetime({ offset: true })
      .transform((at) => new Date(at).toISOString())
      .optional(),
    stop: z.literal(true).optional(),
    tap: z.literal(true).optional(),
    /** The "Hey Life" wake (its phone mark's `start`) whose live words these are, sent by his tap in its bubble. */
    wakeStart: z.iso
      .datetime({ offset: true })
      .transform((at) => new Date(at).toISOString())
      .optional(),
    words: z.string().trim().min(1).max(8000).optional(),
    wroteAt: z.iso.datetime().optional(),
  })
  .strict();
export const MainSessionAsk = MainSessionAskFields.refine(
  ({ press, key, screen: _screen, ...rest }) =>
    press === undefined ||
    (key !== undefined && Object.keys(rest).length === 0),
  { message: "A press goes only with a key and optional screen." }
)
  .refine(
    (a) =>
      [isAskOf(a) || undefined, a.react, a.stop].filter((x) => x !== undefined)
        .length <= 1,
    {
      message: "`words` (or `files`), `react` and `stop` go one at a time",
    }
  )
  .refine(
    (a) =>
      isAskOf(a) ||
      !(
        a.phoneChanges ||
        (a.wroteAt &&
          !(
            a.stop === true &&
            (a.wakeStart !== undefined || a.key !== undefined)
          )) ||
        a.matter ||
        a.continues
      ),
    {
      message:
        "`phoneChanges`, `matter` and `continues` go only with `words` or `files`; `wroteAt` also with a Stop's key or wake",
    }
  )
  .refine(
    ({ key, siri, words, ...rest }) =>
      !siri ||
      (key !== undefined &&
        words !== undefined &&
        Object.values(rest).every((v) => v === undefined)),
    { message: "`siri` goes only with `words` and a key" }
  )
  .refine(
    (a) =>
      a.input === undefined ||
      (a.words !== undefined &&
        a.siri !== true &&
        a.tap !== true &&
        a.wakeStart === undefined),
    {
      message:
        "`input` goes only with `words` and not with `siri`, `tap` or `wakeStart`",
    }
  )
  .refine((a) => a.reading === undefined || a.input === "live", {
    message: '`reading` goes only with `input: "live"`',
  })
  .refine(
    (a) =>
      a.wakeStart === undefined || a.words !== undefined || a.stop === true,
    {
      message: "`wakeStart` goes only with `words` or `stop`",
    }
  )
  .refine((a) => a.opened === undefined || Object.keys(a).length === 1, {
    message: "`opened` goes alone",
  })
  .refine(
    ({ key: _key, reminder, ...rest }) =>
      reminder === undefined || Object.keys(rest).length === 0,
    { message: "`reminder` goes alone" }
  )
  .refine(
    ({ key: _key, ringing, ...rest }) =>
      ringing === undefined || Object.keys(rest).length === 0,
    { message: "`ringing` goes alone" }
  )
  .refine(
    ({ key: _key, confirmVoice, ...rest }) =>
      confirmVoice === undefined || Object.keys(rest).length === 0,
    { message: "`confirmVoice` goes alone" }
  )
  .refine((a) => a.speechStart === undefined || a.wakeStart !== undefined, {
    message: "`speechStart` goes only with `wakeStart`",
  })
  .refine(
    (a) =>
      a.byTap === undefined ||
      (a.wakeStart !== undefined && a.words !== undefined),
    { message: "`byTap` goes only with `wakeStart` and `words`" }
  )
  .refine(
    (a) =>
      a.closed === undefined ||
      (a.wakeStart !== undefined && a.words !== undefined),
    { message: "`closed` goes only with `wakeStart` and `words`" }
  )
  .refine(
    (a) =>
      a.isPartlyUnconfirmed === undefined ||
      (a.wakeStart !== undefined && a.words !== undefined),
    {
      message: "`isPartlyUnconfirmed` goes only with `wakeStart` and `words`",
    }
  )
  .refine(
    (a) =>
      a.cancelReason === undefined ||
      (a.stop === true && a.wakeStart !== undefined),
    { message: "`cancelReason` goes only with `stop` and `wakeStart`" }
  )
  .refine(
    (a) =>
      a.fromNotification === undefined ||
      (a.key !== undefined && a.words !== undefined),
    { message: "`fromNotification` goes only with `words` and a key" }
  )
  .refine(
    (a) =>
      a.handed === undefined || (a.stop === true && a.wakeStart === undefined),
    { message: "`handed` goes only with `stop` (not `wakeStart`)" }
  );
export type MainSessionAsk = z.infer<typeof MainSessionAsk>;

/**
 * What the main session did on a turn, as recorded by the agent tool server from what each act wrote (never declared
 * by the session): `done` (a confirmed change: `what`, the writer's own plain line of it, and `ref`, what it changed when
 * one opens; on matter `matter` when it named one; `savedWords`, his words it kept, to memory or as an instruction), `agent` (his word about an agent,
 * or his words to it: its name and his words), `card` (a card asked as his: its id), `fix` (a Life change handed to
 * T3), `setting` (one of his phone's own settings changed: his phone reads `read_settings` again).
 */
export type MainSessionAct =
  | {
      kind: "done";
      matter?: string;
      ref?: string;
      /** The reminder it set, changed or stopped: his phone draws it, live, in place of the line. */
      reminder?: string;
      savedWords?: string;
      what?: string;
    }
  | { kind: "setting" }
  | { kind: "liveVoice" }
  | { agent: string; kind: "agent"; told: string }
  | { kind: "requestForOwner"; requestForOwner: string }
  | { kind: "fix" };
/** The error answer of entry `entry` that ended with line `what`. */
export const errorAnswerOf = (
  entry: number,
  what: string,
  errorCode?: "interrupted" | "blocked" | "wake_dismissed" | null,
  action?: FailureAction
): Extract<MainSessionAnswer, { kind: "error" }> => {
  const code =
    errorCode === undefined
      ? isInterrupted(what)
        ? ("interrupted" as const)
        : undefined
      : (errorCode ?? undefined);
  return {
    entry,
    kind: "error",
    what,
    ...(action !== undefined ? { action } : {}),
    ...(code ? { code } : {}),
  };
};

/** Each kind of act, once: a kind added to `MainSessionAct` without its entry here does not compile. */
const ACTS: Record<MainSessionAct["kind"], true> = {
  agent: true,
  done: true,
  fix: true,
  liveVoice: true,
  requestForOwner: true,
  setting: true,
};
/**
 * An answer's receipt (`MemoryReceipt` on the phone): a row per change it confirmed, in order, each its writer's line
 * (`what`), the words it kept and what it opens (`ref`); none when it confirmed nothing, so a reply claiming work shows
 * no receipt.
 */
export function receiptOf(acts: readonly MainSessionAct[]) {
  const rows = acts.flatMap((a) => {
    if (a.kind !== "done") {
      return [];
    }
    const { ref, savedWords } = a;
    // A save kept before each write named itself has its words alone.
    const what =
      a.what ?? (savedWords === undefined ? undefined : "Saved to memory");
    return what === undefined
      ? []
      : [
          {
            what,
            ...(savedWords !== undefined && { savedWords }),
            ...(ref !== undefined && { ref }),
          },
        ];
  });
  return rows.length > 0 ? { rows } : undefined;
}

const isAct = (a: unknown): a is MainSessionAct =>
  typeof a === "object" &&
  a !== null &&
  "kind" in a &&
  typeof a.kind === "string";

const storedActsOf = (acts: string): MainSessionAct[] => {
  const stored: unknown = JSON.parse(acts);
  return Array.isArray(stored) ? stored.filter(isAct) : [];
};

/** The reminders a thread entry's stored `acts` (JSON) set, changed or stopped. */
export const remindersOfActs = (acts: string) =>
  storedActsOf(acts).flatMap((a) =>
    a.kind === "done" && a.reminder !== undefined ? [a.reminder] : []
  );

/** Whether a thread entry's stored `acts` (JSON) requests starting a live voice conversation. */
export const startsLiveVoiceOfStored = (acts: string): boolean =>
  storedActsOf(acts).some((a) => a.kind === "liveVoice");

/** `receiptOf` a thread entry's stored `acts` (JSON), as his phone shows it: a reminder's row says it instead of its line. */
export const receiptOfStored = (acts: string) =>
  receiptOf(
    storedActsOf(acts).filter(
      (a) => !(a.kind === "done" && a.reminder !== undefined)
    )
  );

/** A returning session needs proof of each save, without recopying the saved words into its context. */
export function confirmedChangesOf(acts: string) {
  return receiptOf(storedActsOf(acts))?.rows.map((r) => r.what);
}

export const MAIN_SESSION_ACT_KINDS = Object.keys(
  ACTS
) as MainSessionAct["kind"][];

/**
 * The answer: `reply`, its thread entry (`entry`; \`replyEntry\`, the one holding the answer when this one has no words of its own), its Markdown (`text`, the blocks that passed their checks left in,
 * any other gone), the refs it cites, its acts in order, and Life's reaction to his words, if any; or `error` (what
 * failed; his words are kept on the phone), with its `code` when the phone says it in its own words: Life's agent service is off
 * (`agent_service_off`) or did not answer (`agent_service_unreachable`), or the ask was interrupted while it worked
 * (`interrupted`: Continue, never the same words again).
 */
export type MainSessionAnswer =
  | {
      acts: MainSessionAct[];
      entry: number;
      kind: "reply";
      reaction?: string;
      refs: string[];
      replyEntry?: number;
      text: string;
    }
  | {
      action?: FailureAction;
      code?:
        | "agent_service_off"
        | "agent_service_unreachable"
        | "interrupted"
        | "blocked"
        | "question_closed"
        | "wake_already_asked"
        | "wake_dismissed";
      entry?: number;
      kind: "error";
      what: string;
    };

/**
 * A streamed line before the answer: where his ask stands (`status`: Life holds it, or it waits behind his last ask),
 * that it thinks, a step (`verb` and `what`, written by code from the tool it calls), a chunk of its words, a block once checked, Life's reaction to his words (the eyes when work is handed on, the thumb when
 * an act is done); a new tool separates earlier public updates from the final reply. Keep updates visible during work, and settle on the text after the last tool
 * call. Then `answer`.
 */
export type MainSessionLine =
  | { kind: "status"; state: "received" | "queued" }
  | { entry?: number; kind: "thinking" }
  | { active: boolean; kind: "compacting" }
  | { kind: "step"; verb: string; what: string }
  | { kind: "words"; text: string }
  | { kind: "block_loading"; type: BlockKind }
  | { html: string; kind: "block_delta"; type: BlockKind }
  | { block: unknown; kind: "block"; type: BlockKind }
  | { kind: "reaction"; with: string }
  /** A Face ID check (`request_owner_face_id`) his phone confirms inline: its card's `ref` and `cardVersion`, answered only from this entry while it is on screen. */
  | { cardVersion: string; kind: "face_id"; ref: string }
  | { answer: MainSessionAnswer; kind: "answer" };
/** The connector's mark, on its loopback POST to the main session, of an ask typed in his phone's Ask Life (phone claim, not Siri). */
export const IN_APP_HEADER = "life-in-app";
/** Set by Life's connector host on loopback `/main-session` when `ask_life` was called by a connected assistant (non-owner OAuth app), never accepted from a request body. */
export const ASSISTANT_ASK_HEADER = "life-connected-assistant";

/** Each kind of line, once: a kind added to `MainSessionLine` without its entry here does not compile. */
const LINES: Record<MainSessionLine["kind"], true> = {
  answer: true,
  block: true,
  block_delta: true,
  block_loading: true,
  compacting: true,
  face_id: true,
  reaction: true,
  status: true,
  step: true,
  thinking: true,
  words: true,
};
export const MAIN_SESSION_LINE_KINDS = Object.keys(
  LINES
) as MainSessionLine["kind"][];
