import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { askTimingOf } from "../../agent-service-reads/thread-reads";
import { HOUR, MIN } from "../../core/clock";
import type { LogEvent } from "../../core/log";
import { storeFiles } from "../../sources/voice-server/voice-store";
import { readHearingOutage } from "../watcher/hearing-queue";
import type { Card } from "./card";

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

type Timing = ReturnType<typeof askTimingOf>;
export function spokenProblemsOf(
  events: LogEvent[],
  now: number,
  entryOf: (id: string) => Timing,
  outage: number
) {
  const problems = new Set<keyof typeof headlines>();
  if (now - outage >= TRANSCRIPT) {
    problems.add("recording");
  }
  const wakes = new Map<string, number>();
  const signals = new Map<string, number>();
  for (const e of events) {
    if (e.kind === "spoken.wake" && typeof e.askId === "string") {
      wakes.set(e.askId, Date.parse(e.at));
    } else if (e.kind === "thread.accepted" || e.kind === "spoken.direct") {
      signals.set(`${e.entryId}:${e.stage ?? e.kind}`, Date.parse(e.at));
    }
  }
  for (const [id, at] of wakes) {
    if (now - at < DELIVERY) {
      continue;
    }
    const entry = entryOf(id);
    if (!entry) {
      problems.add("entry");
      continue;
    }
    if (entry.deleted) {
      continue;
    }
    // Confirmation reuses the refusal's entry. No evidence before this wake counts.
    const seen = (stage: string) =>
      signals.get(`${entry.id}:${stage}`) ?? Number.NEGATIVE_INFINITY;
    if (seen("spoken.direct") < at && seen("thread.heard") < at) {
      problems.add("receipt");
    }
    const answered = entry.answered
      ? Date.parse(entry.answered)
      : Number.NEGATIVE_INFINITY;
    if (answered < at) {
      if (now - at >= OUTCOME) {
        problems.add("answer");
      }
    } else if (
      now - answered >= DELIVERY &&
      Math.max(seen("thread.answered"), seen("thread.failed")) < answered
    ) {
      problems.add("outcome");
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
