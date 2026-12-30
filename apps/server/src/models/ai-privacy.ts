import { clock } from "../core/clock";

// Process-local only. Never accept a request, provider response or free-form label here.
interface Attempt {
  at: string;
  categories: ("text" | "image")[];
  outcome: "attempted" | "blocked";
  recipient: "openrouter";
}

const events: Attempt[] = [];
const LIMIT = 50;

export function recordModelAttempt(
  recipient: Attempt["recipient"],
  hasImages: boolean,
  outcome: Attempt["outcome"]
) {
  events.unshift({
    at: clock().toISOString(),
    categories: hasImages ? ["text", "image"] : ["text"],
    outcome,
    recipient,
  });
  if (events.length > LIMIT) events.pop();
}

export function recordIsolatedModelAttempt(
  hasImages: boolean,
  outcome: Attempt["outcome"]
) {
  recordModelAttempt("openrouter", hasImages, outcome);
}

export function readModelPrivacy() {
  return {
    coverage: events.length ? "partial" : "unknown",
    events: structuredClone(events),
    since: events.at(-1)?.at ?? null,
  };
}
