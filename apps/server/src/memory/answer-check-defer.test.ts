import { afterEach, beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { clock, DAY } from "../core/clock";
import { answerCheck } from "./answer-check";
import { appendAttentionMatter, findAttentionMatter } from "./attention-store";
import type { InboxCheck } from "./checks";
import {
  ATTENTION_MATTERS,
  CORRECTIONS,
  readCorrections,
} from "./memory-files";

// His Not now on a matter's card (plan step 3): defer when it carries no time of its own, snooze when it does.

const clean = () => {
  rmSync(CORRECTIONS, { force: true });
  rmSync(ATTENTION_MATTERS, { force: true });
};
beforeEach(clean);
afterEach(clean);

const said = () =>
  readCorrections().map(({ at: _at, schemaVersion: _v, ...c }) => c);

test("Not now with no time of its own defers the matter (no lapse brings it back) and holds the card to its private recheck; with a deadline it snoozes", async () => {
  const matter = (id: string) => ({
    areas: [],
    at: clock().toISOString(),
    deadline: null,
    delivery: "offer" as const,
    evidence: "strong" as const,
    feedback: null,
    goal: "The data agreement is signed",
    id,
    impact: "medium" as const,
    materialChange: "none" as const,
    matterKey: id,
    nextCheck: null,
    notifiedAt: null,
    notifiedDeadline: null,
    notifiedVersions: null,
    people: [],
    policyHash: "0123456789abcdef",
    projects: [],
    rev: 1,
    schemaVersion: 1 as const,
    snoozedUntil: null,
    sources: [{ at: clock().toISOString(), sourceRef: "msg:gmail|a1" }],
    state: "open" as const,
    steps: [],
    title: "Data agreement",
    unknowns: [],
  });
  appendAttentionMatter(matter("matter_000000000091"));
  appendAttentionMatter(matter("matter_000000000092"));
  const moveOf = (id: string, due?: string) =>
    ({
      group: "your move",
      kind: "your move",
      ref: `move:${id}/obs_000000000091`,
      ...(due ? { deadline: due } : {}),
      matter: { id, name: "Data agreement" },
      options: [{ id: "not-now" }],
    }) as unknown as InboxCheck;
  await answerCheck(
    moveOf("matter_000000000091"),
    { options: ["not-now"] },
    "session"
  );
  const deferred = findAttentionMatter("matter_000000000091");
  expect(deferred?.deferredAt).toBeDefined();
  expect(deferred?.snoozedUntil).toBeNull();
  expect(said()[0]).toMatchObject({ until: deferred?.nextCheck });
  const deadline = new Date(clock().getTime() + 2 * DAY).toISOString();
  await answerCheck(
    moveOf("matter_000000000092", deadline),
    { options: ["not-now"] },
    "session"
  );
  const snoozed = findAttentionMatter("matter_000000000092");
  expect(snoozed?.deferredAt).toBeUndefined();
  expect(snoozed?.snoozedUntil).toBe((said()[1] as { until: string }).until);
});
