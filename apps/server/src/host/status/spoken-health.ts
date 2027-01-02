import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { askTimingOf } from "../../agent-service-reads/thread-reads";
import { HOUR, MIN } from "../../core/clock";
import type { LogEvent } from "../../core/log";
import { storeFiles } from "../../voice-server/voice-store";
import type { Card } from "../health/card";
import { readHearingOutage } from "../watcher/spoken-ask/hearing-queue";

// Alert thresholds only. Never expire work or stop retrying a transcript.
const DELIVERY = 5 * MIN;
const OUTCOME = HOUR;
const TRANSCRIPT = 15 * MIN;

const headlines = {
  recording: "A recording has been unavailable for 15 minutes",
  entry: "A spoken request never opened in Life",
  receipt: "Apple hasn't confirmed a receipt notification",
  answer: "A spoken request has waited an hour for an outcome",
  outcome: "Apple hasn't confirmed an outcome notification",
};

type ProblemKey = keyof typeof headlines;
type Timing = ReturnType<typeof askTimingOf>;

const spokenEventsOf = (events: LogEvent[]) => {
  const wakes = new Map<string, number>();
  const signals = new Map<string, number>();
  // Asks the intake settled with no entry of their own: his tap's entry holds them, or a real ask overtook the end.
  const dropped = new Set<string>();
  // Entries a false wake ended with no push (`isFalseWake`).
  const quiet = new Set<string>();
  for (const e of events) {
    if (e.kind === "spoken.wake" && typeof e.askId === "string") {
      wakes.set(e.askId, Date.parse(e.at));
    } else if (e.kind === "spoken.dropped" && typeof e.askId === "string") {
      dropped.add(e.askId);
    } else if (
      typeof e.entryId === "number" &&
      ((e.kind === "thread.accepted" && typeof e.stage === "string") ||
        (e.kind === "spoken.direct" && typeof e.askId === "string"))
    ) {
      const key =
        e.kind === "spoken.direct"
          ? `${e.entryId}:direct:${String(e.askId)}`
          : `${e.entryId}:${String(e.stage)}`;
      if (e.isQuiet === true) {
        quiet.add(String(e.askId));
      }
      signals.set(
        key,
        Math.max(signals.get(key) ?? Number.NEGATIVE_INFINITY, Date.parse(e.at))
      );
    }
  }
  return { dropped, quiet, signals, wakes };
};

const addWakeProblems = (
  id: string,
  entry: Timing,
  at: number,
  now: number,
  signals: Map<string, number>,
  isQuiet: boolean,
  problems: Set<ProblemKey>
) => {
  if (!entry) {
    problems.add("entry");
    return;
  }
  if (entry.deleted !== null && entry.deleted !== "") {
    return;
  }
  // No evidence before this wake counts.
  const seen = (stage: string) =>
    signals.get(`${entry.id}:${stage}`) ?? Number.NEGATIVE_INFINITY;
  if (seen(`direct:${id}`) < at && seen("thread.heard") < at) {
    problems.add("receipt");
  }
  const answered =
    entry.answered !== null && entry.answered !== ""
      ? Date.parse(entry.answered)
      : Number.NEGATIVE_INFINITY;
  if (answered < at) {
    if (now - at >= OUTCOME) {
      problems.add("answer");
    }
    return;
  }
  if (
    !isQuiet &&
    now - answered >= DELIVERY &&
    Math.max(seen("thread.answered"), seen("thread.failed")) < answered
  ) {
    problems.add("outcome");
  }
};

export function spokenProblemsOf(
  events: LogEvent[],
  now: number,
  entryOf: (id: string) => Timing,
  outage: number
) {
  const problems = new Set<ProblemKey>();
  if (now - outage >= TRANSCRIPT) {
    problems.add("recording");
  }
  const { dropped, quiet, signals, wakes } = spokenEventsOf(events);
  for (const [id, at] of wakes) {
    if (now - at >= DELIVERY && !dropped.has(id)) {
      addWakeProblems(
        id,
        entryOf(id),
        at,
        now,
        signals,
        quiet.has(id),
        problems
      );
    }
  }
  return [...problems];
}

export function spokenHealthCards(events: LogEvent[], now: number): Card[] {
  const outage = readHearingOutage(storeFiles());
  const withoutStore = spokenProblemsOf(events, now, () => null, outage);
  const read = readAgentServiceStore(
    (db) => spokenProblemsOf(events, now, (id) => askTimingOf(db, id), outage),
    withoutStore
  );
  // Agents off is deliberate. The Agents card reports an unreadable store.
  const issues =
    read.state === "ok"
      ? read.value
      : spokenProblemsOf([], now, () => null, outage);
  return issues.map((stage) => ({
    group: "outputs",
    headline: headlines[stage],
    id: `spoken-${stage}`,
    name: "Hey Life",
    tone: "bad",
    word: "overdue",
  }));
}
