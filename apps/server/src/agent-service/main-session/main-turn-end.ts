import { SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { lifeRefsOf } from "../../memory/refs/refs";
import type { MainSessionAnswer } from "../../wire/main-session-wire";
import {
  COULD_NOT_FINISH,
  NO_ANSWER,
  PROVIDER_FAILURE,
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
// Exact Life outcomes only. Stop, arbitrary refusal text and runtime errors never cross this boundary.
export const askFailures = new Map([
  [COULD_NOT_START, "ask_start_failed"],
  ...Object.values(PROVIDER_FAILURE).map(
    (line) => [line, "ask_provider_failed"] as const
  ),
  [RUN_FAILURE.stream, "ask_stream_lost"],
  [RUN_FAILURE.host, "ask_host_stopped"],
  [NO_ANSWER, "ask_no_answer"],
  [COULD_NOT_FINISH, "ask_interrupted"],
] as const);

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
  isStoppedByOwner = false
): Promise<{
  answer: MainSessionAnswer;
  write: (txDb: AgentService["db"]) => void;
}> {
  const failed = (why: string) => ({
    answer: errorAnswerOf(entry, why),
    write: (txDb: AgentService["db"]) => endEntryWith(txDb, entry, why, true),
  });
  if (!end.ok) {
    if (isStoppedByOwner) {
      return failed(STOPPED);
    }
    if (end.why === COULD_NOT_START) {
      return failed(COULD_NOT_START);
    }
    log("agent-service.turn", {
      ok: false,
      what: "main.failed",
      why: end.why ?? "no reason",
    });
    return failed(
      end.failure
        ? RUN_FAILURE[
            end.failure === "provider"
              ? (end.providerFailure ?? "provider")
              : end.failure
          ]
        : isOwnFailure
          ? COULD_NOT_START
          : COULD_NOT_FINISH
    );
  }
  const words = await heard.text();
  // A reaction has no text of its own. A spoken notification needs a settled preview.
  const text =
    state.words[0]?.isSpoken && heard.reaction && !words.trim()
      ? `Life replied with ${heard.reaction}.`
      : words;
  if (!(text.trim() || heard.reaction)) {
    return failed(NO_ANSWER);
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
