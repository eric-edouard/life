import { z } from "zod";

import type { UsageLimitProvider } from "../../core/agent-providers";
import {
  driverOfProviderName,
  UNKNOWN_PROVIDER_NAME,
  USAGE_LIMIT_PROVIDERS,
} from "../../core/agent-providers";
import { clock } from "../../core/clock";
import type { PrePromptRefusal } from "../../core/pre-prompt-refusal";
import { PRE_PROMPT_REFUSAL_REASONS } from "../../core/pre-prompt-refusal";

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

/** A request from before the owner’s requests-only boundary. */
const TOO_OLD = "That request was too old. Say it again if you still want it.";

/** Every reason an ask refused for his voice ends with (`isVoiceRefusalAsk`): the intake stores one, the thread shows it. */
export const VOICE_REFUSAL = {
  notRecognized:
    "Life didn’t recognize your voice. Say “Hey Life” to try again.",
  notSetUp: "Life didn’t know your voice yet, so it did nothing.",
  tooOld: TOO_OLD,
  unchecked: "Life couldn’t check your voice. Say “Hey Life” to try again.",
} as const;
export type VoiceRefusal = (typeof VOICE_REFUSAL)[keyof typeof VOICE_REFUSAL];

/** The reason stored on an ask the ledger says was refused for his voice. Any other words prove no reason: unchecked. */
export const voiceRefusalOf = (stored: string | null): VoiceRefusal =>
  Object.values(VOICE_REFUSAL).find((reason) => reason === stored) ??
  VOICE_REFUSAL.unchecked;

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
export function presentThreadFailureWithFormatter(
  raw: string | null | undefined,
  ctx: UsageStatusContext,
  formatReset: (
    iso: string | undefined,
    timeZone: string,
    now?: Date
  ) => string | undefined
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
    const until = formatReset(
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
    const until = formatReset(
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
export function presentWorkerLimitFailureWithFormatter(
  input: {
    limit?: UsageLimitWindow;
    provider: UsageLimitProvider;
    resetAt?: string;
  },
  ctx: { now?: Date; timeZoneOf: (iso: string) => string },
  formatReset: (
    iso: string | undefined,
    timeZone: string,
    now?: Date
  ) => string | undefined
): string {
  const now = ctx.now ?? clock();
  const who = providerSubjectOf(input.provider);
  if (input.limit) {
    const label = usageWindowLabelOf(input.limit);
    const until = formatReset(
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
    const until = formatReset(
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
