import { HOUR, iso, MIN, SECOND } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { ASK_JOIN_GAP_MS } from "../../core/quiet";
import type { MarkedWakeEnd } from "../../records/ledger-entry";
import type { Store } from "../../sources/voice-server/voice-store";
import {
  storedTurnsBetween,
  turnRef,
  twinTurnRefs,
  type VoiceTurnRow,
  voiceTurnOf,
  whose,
} from "../../sources/voice-server/voice-turns";
import { ask, readAskForRef, readAsksForRefs } from "../acts/asks";
import { NAMING_MS, type Pending } from "./hearing-queue";

// A wake his phone marked ("On it") always ends with something he sees (`.claude/rules/agent-service.md`, "Every spoken ask
// ends with something he sees"). When the hearing (`hear-wake-words.ts`) made no ask of a marked recording, this pass
// records one ask with no words and the reason (`markedWakeEnd`), which the intake ends at once with its line and no turn,
// like a misheard wake (`spoken-and-told-ask-intake.ts`). One per recording (`wake:<job>`, the ask's ref), never a stranger's
// words. Only the voice server's contract fields are read: a job's `state` and `wakeRange`, its turns and their speakers.

/** How far back a marked recording is looked at: past an outage or a new install, an hour-old wake ends no more. */
const LOOKBACK_MS = HOUR;
/** Matches the hearing's own boundary tolerance on a wake interval. */
const WAKE_TOLERANCE_MS = 500;
/** Margin past the hearing's own longest waits (a bare greeting's minute after its end, a voice's naming). */
const MARGIN_MS = 10 * SECOND;

interface MarkedJob {
  id: string;
  state: string | null;
  wake_end_at: string;
  wake_start_at: string;
}

const refOf = (job: string) => `wake:${job}`;

/** A recording's turns as stored, with their conversation. */
const turnsOf = (store: Store, job: string) =>
  store.db
    .query<VoiceTurnRow, [string]>(
      "select * from turns where job_id = ? order by start_at, turn_index"
    )
    .all(job)
    .map((row) => ({
      ...voiceTurnOf(row, new Map()),
      conversation: row.conversation_id,
    }));
type JobTurn = ReturnType<typeof turnsOf>[number];

/** Whether an ask or a mark of the hearing already covers this recording's speech, or a computer that recorded it too asked it. */
const isCovered = (
  store: Store,
  job: MarkedJob,
  turns: readonly JobTurn[]
): boolean => {
  if (
    store.db
      .query<{ one: number }, [string, string]>(
        "select 1 as one from marks where job_id = ?1 or refs like ?2 limit 1"
      )
      .get(job.id, `%"${job.id}:%`)
  ) {
    return true;
  }
  if (
    readAsksForRefs(
      wakeTurnsOf(job, turns).flatMap((t) =>
        twinTurnRefs(store, t.jobId, t.turnIndex)
      )
    ).length > 0
  ) {
    return true;
  }
  const near = new Set(turns.map((t) => t.conversation));
  const from = new Date(
    Date.parse(job.wake_start_at) - ASK_JOIN_GAP_MS
  ).toISOString();
  const last =
    turns
      .map((t) => t.at)
      .toSorted()
      .at(-1) ?? from;
  const to = new Date(Date.parse(last) + 1).toISOString();
  return [...near].some((conversation) =>
    storedTurnsBetween(store, conversation, from, to).some(
      (t) => readAskForRef(turnRef(t.jobId, t.turnIndex, t.at)) !== undefined
    )
  );
};

/** The turns overlapping the wake interval (`[wake_start_at - 500 ms, wake_end_at + 500 ms]`), else all turns. */
const wakeTurnsOf = (
  job: MarkedJob,
  turns: readonly JobTurn[]
): readonly JobTurn[] => {
  const start = Date.parse(job.wake_start_at) - WAKE_TOLERANCE_MS;
  const end = Date.parse(job.wake_end_at) + WAKE_TOLERANCE_MS;
  const atWake = turns.filter(
    (t) => Date.parse(t.at) <= end && Date.parse(t.end ?? t.at) >= start
  );
  return atWake.length > 0 ? atWake : turns;
};

/** Why this marked recording ends silently today, or undefined while it is covered or not settled yet. */
const endOf = (
  store: Store,
  job: MarkedJob,
  turns: readonly JobTurn[],
  pending: Pending,
  now: number
): { wakeTurn?: JobTurn; why: MarkedWakeEnd } | undefined => {
  if (job.state !== "completed" && job.state !== "failed") {
    return undefined;
  }
  if (
    turns.some((t) => pending.has(t.conversation)) ||
    isCovered(store, job, turns)
  ) {
    return undefined;
  }
  if (job.state === "failed") {
    return { why: "wordsFailed" };
  }
  const latest = Math.max(
    Date.parse(job.wake_end_at) + MIN,
    ...turns.map((t) => Date.parse(t.seen ?? t.at) + NAMING_MS),
    ...turns.map((t) => Date.parse(t.end ?? t.at) + MIN)
  );
  if (now < latest + MARGIN_MS) {
    return undefined;
  }
  const heard = wakeTurnsOf(job, turns);
  const voices = new Set(heard.map((t) => whose(t)));
  if (voices.size === 0 || voices.has("me")) {
    return { wakeTurn: heard[0], why: "noRequest" };
  }
  // Someone the voice server named is not him; a voice it could not name may be his, so Life says it couldn't tell.
  const unknownTurn = heard.find((t) => whose(t) === "unknown");
  return unknownTurn
    ? { wakeTurn: unknownTurn, why: "voiceUnknown" }
    : { wakeTurn: heard[0], why: "notYou" };
};

/**
 * Ends each recent marked wake the hearing left without an ask: one ask with no words and its reason, ended by the intake.
 * Never throws: a failure here leaves the next poll to try again and never holds the hearing.
 */
export const endSilentMarkedWakes = (
  store: Store,
  pending: Pending,
  now: number
): void => {
  try {
    const since = new Date(now - LOOKBACK_MS).toISOString();
    const jobs = store.db
      .query<MarkedJob, [string]>(
        `select id, state, wake_start_at, wake_end_at from transcription_jobs
        where wake_start_at is not null and wake_end_at is not null and julianday(wake_start_at) >= julianday(?)`
      )
      .all(since);
    for (const job of jobs) {
      const ref = refOf(job.id);
      if (readAskForRef(ref)) {
        continue;
      }
      const turns = turnsOf(store, job.id);
      const ended = endOf(store, job, turns, pending, now);
      if (ended === undefined) {
        continue;
      }
      const { wakeTurn, why } = ended;
      const endedMs = Math.max(
        Date.parse(job.wake_end_at),
        ...turns.map((t) => Date.parse(t.end ?? t.at))
      );
      const speechEnd = Number.isFinite(endedMs)
        ? new Date(endedMs).toISOString()
        : job.wake_end_at;
      ask(
        { at: job.wake_start_at, quote: "", ref },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "none",
          markedWakeEnd: why,
          // Ids only: `turnRefs` holds the recording's turns; `wakeTurnRef` pins the exact turn the decision used.
          turnRefs: turns.map((t) => turnRef(t.jobId, t.turnIndex, t.at)),
          wakeStart: job.wake_start_at,
          ...(wakeTurn
            ? {
                wakeTurnRef: turnRef(
                  wakeTurn.jobId,
                  wakeTurn.turnIndex,
                  wakeTurn.at
                ),
              }
            : {}),
        },
        "watch",
        `marked wake ended: ${why}`,
        now,
        { arrived: iso(now), ended: speechEnd }
      );
    }
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "watch.marked_wakes" });
  }
};
