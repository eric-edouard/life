import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import { selectionOf } from "../../agent-service-reads/agent-service-read";
import { SECOND } from "../../core/clock";
import {
  type ProviderDiagnostic,
  providerDiagnosticOf,
} from "../../core/developer-reporting";
import { log } from "../../core/log";
import { settings } from "../../core/settings";
import { lifeRefsOf } from "../../memory/refs/refs";
import { zoneAt } from "../../memory/time/zone-store";
import type {
  MainSessionAnswer,
  PrePromptRefusalReason,
  StoredFailure,
  UsageStatusContext,
} from "../../wire/main-session-wire";
import {
  COULD_NOT_FINISH,
  encodeStoredFailure,
  NO_ANSWER,
  PROVIDER_FAILURE,
  presentThreadFailure,
  RUN_FAILURE,
  errorAnswerOf,
} from "../../wire/main-session-wire";
import type { Run, RunEnd, Runtime } from "../runtimes/contract";
import type { AgentService } from "../store/agent-service-writes";
import { BEGIN_WITHIN_MS } from "../wakes/wake-rule";
import type { hearAnswer } from "./main-session-lines";
import type { TurnState } from "./main-session-turn-state";
import { blankDeletedThreadEntries } from "./thread-deletions";
import { answerEntry, endEntryWith } from "./thread-entries";

// How the main session's turn ends (`main-session.ts`): on its own however long it works, on his Stop, or when it never
// began. No clock ends one that works (his word of 17 Dec 2026: "we should not have arbitrary cutoff"): a silent model, a
// dead process and a hung launch are its runtime's to notice.

/** What he sees when Life failed on his ask for a reason of its own: the reason goes to the log (`agent-service.turn`), never to him. */
export const COULD_NOT_START =
  "Life couldn't start on this: say it again in a moment.";
export type AskFailure =
  | ProviderDiagnostic
  | "ask_start_failed"
  | "ask_refused_signed_out"
  | "ask_refused_memory_only"
  | "ask_refused_account_mismatch"
  | "ask_refused_model_unavailable"
  | "ask_refused_account_unavailable"
  | "ask_refused_check_unavailable"
  | "ask_refused_missing_host_hooks"
  | "ask_provider_failed"
  | "ask_stream_lost"
  | "ask_host_stopped"
  | "ask_no_answer"
  | "ask_interrupted";

/** Fixed telemetry category per classified pre-prompt refusal, never prose or raw diagnostics. */
export const PRE_PROMPT_FAILURE_CATEGORY: Record<
  PrePromptRefusalReason,
  AskFailure
> = {
  account_mismatch: "ask_refused_account_mismatch",
  account_unavailable: "ask_refused_account_unavailable",
  check_unavailable: "ask_refused_check_unavailable",
  memory_only: "ask_refused_memory_only",
  missing_host_hooks: "ask_refused_missing_host_hooks",
  model_unavailable: "ask_refused_model_unavailable",
  signed_out: "ask_refused_signed_out",
};

// Exact Life outcomes only. Stop, arbitrary refusal text and runtime errors never cross this boundary.
export const askFailures = new Map<string, AskFailure>([
  [COULD_NOT_START, "ask_start_failed"],
  ...Object.values(PROVIDER_FAILURE).map(
    (line) => [line, "ask_provider_failed"] as const
  ),
  [RUN_FAILURE.stream, "ask_stream_lost"],
  [RUN_FAILURE.host, "ask_host_stopped"],
  [NO_ANSWER, "ask_no_answer"],
  [COULD_NOT_FINISH, "ask_interrupted"],
]);

/** Live read-only account, backup and time-zone context for Ask Life failure display. */
export const usageContextOf = (
  choices = readAgentChoices()
): UsageStatusContext => ({
  canSwitchBackup: !settings().agentService?.roleSelections?.main,
  choices,
  currentInstanceId: selectionOf({ role: "main" })?.instanceId,
  timeZoneOf: zoneAt,
});

/** What he sees on an ask his Stop ended. */
export const STOPPED = "You stopped this.";
/** How long a cancelled run has to end before its session is stopped, then how long that has. */
export const STOP_WAIT = 10 * SECOND;

/** Logs a runtime's refused cancel or stop: the wait after it goes on either way. */
export const notEnded = (what: "cancel" | "stop") => (error: unknown) =>
  log("agent-service.turn", {
    ok: false,
    what: `main.${what}`,
    why: error instanceof Error ? error.message : String(error),
  });

/**
 * How a main-session turn that ended `end` answers entry `entry`: its answer, and the write that stores it with the
 * turn's settlement. A reaction alone is an answer: an act done with nothing to add.
 */
export async function settleMainSessionAnswer(
  end: RunEnd,
  heard: ReturnType<typeof hearAnswer>,
  state: TurnState,
  entry: number,
  isOwnFailure = false,
  isStoppedByOwner = false,
  instanceId?: string
): Promise<{
  answer: MainSessionAnswer;
  failure?: AskFailure;
  storedError?: string;
  write: (txDb: AgentService["db"]) => void;
}> {
  const failed = (
    why: string,
    opts?: {
      code?: "interrupted" | "blocked" | null;
      failure?: AskFailure;
      storedError?: string;
    }
  ) => {
    const stored = opts?.storedError ?? why;
    return {
      answer: errorAnswerOf(entry, why, opts?.code),
      failure: opts?.failure ?? askFailures.get(why),
      storedError: stored,
      write: (txDb: AgentService["db"]) =>
        endEntryWith(txDb, entry, stored, true),
    };
  };
  if (!end.ok) {
    if (isStoppedByOwner) {
      return failed(STOPPED);
    }
    if (end.why === COULD_NOT_START) {
      return failed(COULD_NOT_START, { failure: "ask_start_failed" });
    }
    log("agent-service.turn", {
      ok: false,
      what: "main.failed",
      why: end.why ?? "no reason",
    });
    // Privacy: only the allowlisted provider family and outcome may leave under Share error reports.
    const provider = end.providerUsage?.provider;
    const driver =
      provider === "Claude"
        ? "claudeAgent"
        : provider === "Codex"
          ? "codex"
          : instanceId;
    const limited = end.providerFailure === "usage_limit";
    const cause = !limited
      ? "failed"
      : end.providerUsage?.limit
        ? "plan_limit"
        : "limit_unknown";
    const category = providerDiagnosticOf(
      driver,
      end.usedBackup === true ? `backup_${cause}` : cause
    );
    if (
      end.failure === "provider" &&
      end.providerFailure === "usage_limit" &&
      (end.providerUsage !== undefined || end.providerResetAt !== undefined)
    ) {
      const stored: StoredFailure = {
        failure: "usage_limit",
        provider: end.providerUsage?.provider ?? "AI provider",
        ...(instanceId !== undefined && instanceId !== ""
          ? { instanceId }
          : {}),
        ...(end.providerUsage?.limit ? { limit: end.providerUsage.limit } : {}),
        ...(end.providerResetAt !== undefined
          ? { resetAt: end.providerResetAt }
          : {}),
      };
      const raw = encodeStoredFailure(stored);
      const presented = presentThreadFailure(raw, usageContextOf());
      return failed(presented?.text ?? RUN_FAILURE.usage_limit, {
        code: presented?.isBlocked === true ? "blocked" : "interrupted",
        failure: category,
        storedError: raw,
      });
    }
    const line = end.failure
      ? RUN_FAILURE[
          end.failure === "provider"
            ? (end.providerFailure ?? "provider")
            : end.failure
        ]
      : isOwnFailure
        ? COULD_NOT_START
        : COULD_NOT_FINISH;
    const failure: AskFailure =
      end.failure === "provider"
        ? category
        : end.failure === "stream"
          ? "ask_stream_lost"
          : end.failure === "host"
            ? "ask_host_stopped"
            : isOwnFailure
              ? "ask_start_failed"
              : "ask_interrupted";
    return failed(line, { failure });
  }
  const words = await heard.text();
  // A reaction has no text of its own. A spoken notification needs a settled preview.
  const text =
    state.words[0]?.isSpoken && heard.reaction && !words.trim()
      ? `Life replied with ${heard.reaction}.`
      : words;
  if (!(text.trim() || heard.reaction)) {
    return failed(NO_ANSWER, { failure: "ask_no_answer" });
  }
  const refs = [...new Set([...lifeRefsOf(text), ...heard.refs])];
  return {
    answer: {
      acts: state.acts,
      entry,
      kind: "reply",
      ...(heard.reaction ? { reaction: heard.reaction } : {}),
      refs,
      text,
    },
    write: (txDb) => {
      blankDeletedThreadEntries(txDb);
      answerEntry(txDb, entry, { refs, text });
    },
  };
}

/**
 * How run `run` ends: on its own, with no limit of its own once it began. His Stop (`stopped`, its cancel already sent)
 * and a run not begun within `beginWithin` are both made sure of: one that ignores its cancel has its session stopped
 * (`Runtime.stop`), so nothing holds the next ask.
 */
export async function endOfMainTurn(
  runtime: Pick<Runtime, "cancel" | "stop">,
  run: Run & { ref: string },
  stopped: Promise<unknown>,
  { beginWithin = BEGIN_WITHIN_MS, stopWait = STOP_WAIT } = {}
): Promise<{ end: RunEnd; isEndedSettled: boolean }> {
  const late = Promise.withResolvers<"late">();
  const timer = setTimeout(() => late.resolve("late"), beginWithin);
  run.begun.then(
    () => clearTimeout(timer),
    () => clearTimeout(timer)
  );
  const first = await Promise.race([
    run.ended,
    stopped.then(() => "stopped" as const),
    late.promise,
  ]);
  clearTimeout(timer);
  if (typeof first !== "string") {
    return { end: first, isEndedSettled: true };
  }
  if (first === "late") {
    runtime.cancel(run.ref).catch(notEnded("cancel"));
  }
  const within = () =>
    Promise.race([run.ended, Bun.sleep(stopWait).then(() => null)]);
  let end = await within();
  if (!end) {
    runtime.stop(run.ref).catch(notEnded("stop"));
    end = await within();
  }
  return {
    end:
      first === "stopped" && end?.ok
        ? end
        : {
            ...end,
            ok: false,
            why: first === "late" ? COULD_NOT_START : "cancelled",
          },
    isEndedSettled: end !== null,
  };
}
