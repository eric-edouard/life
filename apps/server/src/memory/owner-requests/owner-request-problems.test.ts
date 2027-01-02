import { expect, test } from "bun:test";

import { z } from "zod";

import { agentRequestOf, pageHintOf } from "./owner-request-problems";

// Regression drop-answer-refuses-reask (#2544): he dropped a card and an agent asked the same thing again at once; only
// his silence held a repeat back. Made-up subject.

const SUBJECT = "obs_000000000c01";
// Its Drop as Life adds it, or an asker's with its drop icon: an id alone is never a Drop.
const OPTIONS = [
  { id: "go", label: "Go" },
  { id: "cancel", label: "Cancel it" },
  { icon: "drop" as const, id: "drop", label: "Drop" },
];
type Changed = Parameters<typeof agentRequestOf>[0]["changed"];
const ask = (changed?: Changed) => ({
  ask: "Decide it",
  options: OPTIONS,
  push: "none",
  recommended: "go",
  subject: SUBJECT,
  ...(changed ? { changed } : {}),
});
const card = (
  answer: string
): Parameters<typeof agentRequestOf>[1][number] => ({
  answer: {
    at: "2026-12-01T10:05:00.000Z",
    id: "dec_000000000001",
    kind: "answered",
    options: [answer],
    schemaVersion: 3,
    via: "connector",
  },
  at: "2026-12-01T10:00:00.000Z",
  options: OPTIONS,
  subject: SUBJECT,
});

test("drop-answer-refuses-reask: after his Drop the same subject is refused, his edit no way past it; a real change is accepted", () => {
  const problemOf = (changed: Changed, answer = "drop") =>
    agentRequestOf(ask(changed), [card(answer)], {}).problem;
  expect(problemOf(undefined)).toContain("he dropped a card on this subject");
  expect(problemOf(["edit:words"])).toContain("he dropped a card");
  expect(problemOf(["deadline"])).toBe(false);
  // His Go is an answer, not a Drop: asking again is the agent's call.
  expect(problemOf(undefined, "go")).toBe(false);
  // An act whose id is `cancel` ("Cancel the gym membership?") is his yes to it, not his Drop: new cards on it go.
  expect(problemOf(undefined, "cancel")).toBe(false);
});

test("pageHintOf keeps the failing need's ask page even when a sibling need is malformed", () => {
  const parsed = z
    .object({
      needs: z.array(z.object({ kind: z.string(), title: z.string() })),
    })
    .safeParse({ needs: [{ kind: "event" }, "bad-sibling"] });
  if (parsed.success) {
    throw new Error("expected parse failure");
  }
  expect(
    pageHintOf({ needs: [{ kind: "event" }, "bad-sibling"] }, parsed.error)
  ).toBe(' Read fetch("ask/event").');
});
