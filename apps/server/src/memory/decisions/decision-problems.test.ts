import { expect, test } from "bun:test";
import { agentDecisionOf } from "./decision-problems";

// Regression drop-answer-refuses-reask (#2544): he dropped a card and an agent asked the same thing again at once; only
// his silence held a repeat back. Made-up subject.

const SUBJECT = "obs_000000000c01";
const OPTIONS = [
  { id: "go", label: "Go" },
  { id: "drop", label: "Drop" },
];
const ask = (changed?: string[]) => ({
  ask: "Decide it",
  options: OPTIONS,
  recommended: "go",
  subject: SUBJECT,
  ...(changed ? { changed } : {}),
});
const card = (answer: string) =>
  ({
    answer: { options: [answer] },
    at: "2026-12-01T10:00:00.000Z",
    options: OPTIONS,
    state: "answered",
    subject: SUBJECT,
  }) as unknown as Parameters<typeof agentDecisionOf>[1][number];

test("drop-answer-refuses-reask: after his Drop the same subject is refused, his edit no way past it; a real change is accepted", () => {
  const problemOf = (changed: string[] | undefined, answer = "drop") =>
    agentDecisionOf(ask(changed), [card(answer)], {}).problem;
  expect(problemOf(undefined)).toContain("he dropped a card on this subject");
  expect(problemOf(["edit:shorter"])).toContain("he dropped a card");
  expect(problemOf(["the deadline moved to Friday"])).toBe(false);
  // His Go is an answer, not a Drop: asking again is the agent's call.
  expect(problemOf(undefined, "go")).toBe(false);
});
