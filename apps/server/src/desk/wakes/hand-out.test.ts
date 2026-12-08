import { afterEach, expect, setSystemTime, test } from "bun:test";
import { clock } from "../../core/clock";
import { heldByAgents } from "../../desk-store/desk-read";
import { isHeldOf } from "../../memory/matters/held-matters";
import { matterFinderOf } from "../../memory/matters/matter-steps";
import { dismissedIdsOf } from "../../memory/matters/matters";
import { register } from "../door/agent-actions";
import { setup } from "../test-support/test-desk";
import {
  DECISION_WITHIN_MS,
  FIRST_TURN_WAIT,
  handOutOf,
  isDecisionOverdue,
} from "./hand-out";

// What the desk starts an agent on. Made-up matters, steps and agents.

afterEach(() => {
  setSystemTime();
});

const AT = "2026-11-18T09:00:00.000Z";
const m = (id: string, steps: string[]) => ({
  id,
  nextStep: { kind: "do" as const, text: "Do it" } as never,
  projects: [],
  steps: steps.map((ref) => ({ at: AT, ref })),
});
const book = [
  m("mat_a", ["obs_a1", "obs_a2"]),
  m("mat_b", ["obs_b1"]),
  m("mat_c", ["obs_c1"]),
];
const heldOn = (...steps: string[]) =>
  isHeldOf(
    steps.map((step) => ({
      agent: "agt_000000000001",
      closedAt: null,
      openedBy: "owner" as const,
      outcome: null,
      project: null,
      status: "active",
      step,
      whyNotStarted: null,
    }))
  );
/** The pick over `book`, no gate but what `over` sets: the steps his dismissals were pinned to, the hold rule, the matters. */
const pick = (
  over: {
    dismissed?: string[][];
    isHeld?: ReturnType<typeof isHeldOf>;
    isWaiting?: (id: string) => boolean;
    matters?: typeof book;
    room?: number;
  } = {}
) => {
  const matters = over.matters ?? book;
  return handOutOf({
    facts: {
      agentFor: () => "agt_000000000001",
      decisions: [],
      dismissed: dismissedIdsOf(matterFinderOf(matters), over.dismissed ?? []),
      isHeld: over.isHeld ?? heldOn(),
      isHis: () => true,
      isParked: () => false,
      isWaiting: over.isWaiting,
    },
    matters,
    room: over.room ?? 1,
  })[0]?.id;
};

test("the top matter is the first of his ranking, and none when the ranking is empty", () => {
  expect(pick()).toBe("mat_a");
  expect(pick({ matters: [] })).toBeUndefined();
});

test("a matter an agent is anchored on is skipped", () => {
  expect(pick({ isHeld: heldOn("obs_a2") })).toBe("mat_b");
});

test("his stopped agent holds its matter; a project's agent holds none", () => {
  const { desk } = setup();
  const own = (subject: object) =>
    register(desk, { brief: "Test brief", runtime: "fake", ...subject });
  const stopped = own({ steps: ["obs_a1"] });
  desk.db.run("update agent set status = 'stopped' where id = ?", [stopped]);
  own({ project: "test-bakery" });
  const holds = heldByAgents(desk.db);
  // A project's agent's own listening holds nothing.
  expect(holds.map((h) => h.step)).toEqual(["obs_a1"]);
  expect(pick({ isHeld: isHeldOf(holds) })).toBe("mat_b");
});

test("a matter he dismissed is skipped, found by the steps it was pinned to", () => {
  expect(pick({ dismissed: [["obs_a1"]] })).toBe("mat_b");
  expect(pick({ dismissed: [["obs_a1"], ["obs_b1"]] })).toBe("mat_c");
});

test("no matter qualifies: none", () => {
  expect(
    pick({ isHeld: heldOn("obs_a1", "obs_b1", "obs_c1") })
  ).toBeUndefined();
});

test("a look takes the first matters that qualify, as many as its room", () => {
  const ids = (room: number) =>
    handOutOf({
      facts: {
        decisions: [],
        dismissed: new Set(),
        isHeld: heldOn("obs_b1"),
        isHis: () => true,
        isParked: () => false,
      },
      matters: book,
      room,
    }).map((v) => v.id);
  expect(ids(2)).toEqual(["mat_a", "mat_c"]);
  expect(ids(0)).toEqual([]);
});

// A matter waiting on its expected fact (step 3's wait) is the matter's own wait: no agent starts on it before a match or its next look.
test("a matter that waits until its next look is skipped", () => {
  expect(pick({ isWaiting: (id) => id === "mat_a" })).toBe("mat_b");
});

test("a handed-out agent whose first turn began 2 hours ago is overdue when it neither asked a card nor waits", () => {
  const now = clock().getTime();
  const a = {
    closed_at: null as string | null,
    first_begun_at: new Date(now - DECISION_WITHIN_MS).toISOString(),
    opened_by: "desk" as const,
    wait_is_default: 1,
    wait_reason: "default wait" as string | null,
  };
  expect(isDecisionOverdue(a, false, now)).toBe(true);
  expect(isDecisionOverdue(a, false, now - 1)).toBe(false);
  expect(isDecisionOverdue(a, true, now)).toBe(false);
  // It works, then waits: its own wait keeps it, even once run out (its next turn is due); the desk's default does not.
  const own = { ...a, wait_is_default: 0, wait_reason: "his quote" };
  expect(isDecisionOverdue(own, false, now)).toBe(false);
  // The wait it opened with is not its own.
  expect(
    isDecisionOverdue({ ...own, wait_reason: FIRST_TURN_WAIT }, false, now)
  ).toBe(true);
  expect(isDecisionOverdue({ ...a, first_begun_at: null }, false, now)).toBe(
    false
  );
  expect(
    isDecisionOverdue({ ...a, opened_by: "owner" as const }, false, now)
  ).toBe(false);
  expect(
    isDecisionOverdue(
      { ...a, closed_at: "2026-11-18T09:00:00.000Z" },
      false,
      now
    )
  ).toBe(false);
});
