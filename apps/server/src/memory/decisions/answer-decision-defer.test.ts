import { afterEach, beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { clock, DAY } from "../../core/clock";
import { seedMatters } from "../../test-data/test-matters";
import { recordMatterControl } from "../matters/matter-controls";
import { shouldInterrupt } from "../matters/matter-delivery";
import { appendMatterEvent } from "../matters/matter-events";
import { recheckOf } from "../matters/matter-state";
import { findMatter } from "../matters/matter-store";
import { laterUntilOf } from "../matters/matters";
import { CORRECTIONS, MATTER_LOG, readCorrections } from "../memory-files";
import { answerDecision, liftLaterOf } from "./answer-decision";
import type { InboxDecision } from "./decisions";

// His Not now on a matter's card (plan step 3): defer when it carries no time of its own, snooze when it does.

const clean = () => {
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
};
beforeEach(clean);
afterEach(clean);

const said = () =>
  readCorrections().map(({ at: _at, schemaVersion: _v, ...c }) => c);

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
  nextLook: null,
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
const moveOf = (id: string, due?: string) =>
  ({
    group: "your move",
    kind: "your move",
    ref: `move:${id}/obs_000000000091`,
    ...(due ? { deadline: due } : {}),
    matter: { id, name: "Data agreement" },
    options: [{ id: "not-now" }],
  }) as unknown as InboxDecision;

test("Not now with no time of its own defers the matter (no lapse brings it back) and holds the card to its private recheck; with a deadline it snoozes", async () => {
  seedMatters([matter("matter_000000000091")]);
  seedMatters([matter("matter_000000000092")]);
  await answerDecision(
    moveOf("matter_000000000091"),
    { options: ["not-now"] },
    "session"
  );
  const deferred = findMatter("matter_000000000091");
  expect(deferred?.deferredAt).toBeDefined();
  expect(deferred?.snoozedUntil).toBeNull();
  // Held to its private recheck.
  expect(said()[0]).toMatchObject({
    until: deferred && recheckOf(deferred),
  });
  const deadline = new Date(clock().getTime() + 2 * DAY).toISOString();
  await answerDecision(
    moveOf("matter_000000000092", deadline),
    { options: ["not-now"] },
    "session"
  );
  const snoozed = findMatter("matter_000000000092");
  expect(snoozed?.deferredAt).toBeUndefined();
  expect(snoozed?.snoozedUntil).toBe((said()[1] as { until: string }).until);
  // His own time wins over Life's pick, past or beside another answer refused.
  const his = new Date(clock().getTime() + 3_600_000).toISOString();
  seedMatters([matter("matter_000000000093")]);
  const mine = moveOf("matter_000000000093");
  await answerDecision(mine, { options: ["not-now"], until: his }, "session");
  expect(findMatter("matter_000000000093")?.snoozedUntil).toBe(his);
  expect(said()[2]).toMatchObject({ until: his });
  const past = new Date(clock().getTime() - 1).toISOString();
  await expect(
    answerDecision(mine, { options: ["not-now"], until: past }, "session")
  ).rejects.toThrow("not in the future");
  await expect(
    answerDecision(mine, { options: ["done"], until: his }, "session")
  ).rejects.toThrow("`until` goes with"); // His Undo lifts it at once: back to him now, the matter too.
  await liftLaterOf(mine.ref);
  expect(laterUntilOf(mine.ref)).toBeUndefined();
  expect(findMatter("matter_000000000093")?.snoozedUntil).toBeNull();
  expect(await liftLaterOf(mine.ref)).toBeUndefined();
  // A decision's Later holds its matter too: its Undo lifts the matter its `deferred` line named, not its ref.
  seedMatters([matter("matter_000000000094")]);
  const decision = {
    ...moveOf("matter_000000000094"),
    group: "agent question",
    kind: "agent question",
    ref: "dec_000000000094",
  } as unknown as InboxDecision;
  await answerDecision(decision, { options: ["later"], until: his }, "session");
  expect(findMatter("matter_000000000094")?.snoozedUntil).toBe(his);
  expect(said().at(-1)).toMatchObject({ matter: "matter_000000000094" });
  await liftLaterOf(decision.ref);
  expect(findMatter("matter_000000000094")?.snoozedUntil).toBeNull();
});

test("later-undo-folded-matter: Undo of a Later on a matter folded since lifts the matter it went into", async () => {
  seedMatters([matter("matter_000000000095"), matter("matter_000000000096")]);
  const his = new Date(clock().getTime() + 3_600_000).toISOString();
  const decision = {
    ...moveOf("matter_000000000095"),
    group: "agent question",
    kind: "agent question",
    ref: "dec_000000000095",
  } as unknown as InboxDecision;
  await answerDecision(decision, { options: ["later"], until: his }, "session");
  appendMatterEvent({
    at: clock().toISOString(),
    by: "code",
    into: "matter_000000000096",
    kind: "merged_into",
    matterId: "matter_000000000095",
  });
  recordMatterControl("matter_000000000096", { kind: "snooze", until: his });
  await liftLaterOf(decision.ref);
  expect(findMatter("matter_000000000096")?.snoozedUntil).toBeNull();
});

test("later-undo-restores-recheck: after Undo of a Not now, the matter is neither deferred nor snoozed, and does not interrupt", async () => {
  seedMatters([matter("matter_000000000097")]);
  const move = moveOf("matter_000000000097");
  await answerDecision(move, { options: ["not-now"] }, "session");
  expect(findMatter("matter_000000000097")?.deferredAt).toBeDefined();
  await liftLaterOf(move.ref);
  const lifted = findMatter("matter_000000000097");
  expect(lifted?.deferredAt).toBeUndefined();
  expect(lifted?.snoozedUntil).toBeNull();
  expect(lifted && shouldInterrupt(lifted, clock())).toBe(false);
});
