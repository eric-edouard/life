import { afterEach, expect, setSystemTime, test } from "bun:test";
import { heldByAgents } from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { isHeldOf } from "../../memory/matters/held-matters";
import { FIRST_TURN_WAIT, register } from "../assignments/assignment-writes";
import { seeding, setup } from "../test-support/test-agent-service";
import {
  FIRST_REQUEST_OR_WAIT_DEADLINE_MS,
  isFirstRequestOrWaitOverdue,
  nextMatterAssignmentsOf,
} from "./automatic-matter-assignment";

// What the agent service starts an agent on. Made-up matters, steps and agents.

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
const heldOn = (...matters: string[]) =>
  isHeldOf(
    matters.map((matterId) => ({
      agent: "agt_000000000001",
      closedAt: null,
      matterId,
      openedBy: "owner" as const,
      outcome: null,
      status: "active",
      whyNotStarted: null,
    }))
  );
/** The pick over `book`, no gate but what `over` sets: dismissed matter ids, the hold rule, the matters. */
const pick = (
  over: {
    dismissed?: readonly string[];
    isHeld?: ReturnType<typeof isHeldOf>;
    isWaiting?: (id: string) => boolean;
    matters?: typeof book;
    room?: number;
  } = {}
) => {
  const matters = over.matters ?? book;
  return nextMatterAssignmentsOf({
    facts: {
      agentFor: () => "agt_000000000001",
      decisions: [],
      dismissed: new Set(over.dismissed),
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

test("a matter an agent holds is skipped", () => {
  expect(pick({ isHeld: heldOn("mat_a") })).toBe("mat_b");
});

test("his stopped agent holds its matter; an agent on its own holds none", () => {
  const { agentService } = setup();
  const own = (subject: object) =>
    register(agentService, {
      brief: "Test brief",
      runtime: "fake",
      ...subject,
    });
  const stopped = own({ matter: "mat_a" });
  seeding(agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [stopped]
  );
  own({});
  const holds = heldByAgents(agentService.db);
  // An agent's own assignment holds nothing.
  expect(holds.map((h) => h.matterId)).toEqual(["mat_a"]);
  expect(pick({ isHeld: isHeldOf(holds) })).toBe("mat_b");
});

test("a matter he dismissed is skipped", () => {
  expect(pick({ dismissed: ["mat_a"] })).toBe("mat_b");
  expect(pick({ dismissed: ["mat_a", "mat_b"] })).toBe("mat_c");
});

test("no matter qualifies: none", () => {
  expect(pick({ isHeld: heldOn("mat_a", "mat_b", "mat_c") })).toBeUndefined();
});

test("a look takes the first matters that qualify, as many as its room", () => {
  const ids = (room: number) =>
    nextMatterAssignmentsOf({
      facts: {
        decisions: [],
        dismissed: new Set(),
        isHeld: heldOn("mat_b"),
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
    first_begun_at: new Date(
      now - FIRST_REQUEST_OR_WAIT_DEADLINE_MS
    ).toISOString(),
    opened_by: "desk" as const,
    wait_is_default: 1,
    wait_reason: "default wait" as string | null,
  };
  expect(isFirstRequestOrWaitOverdue(a, false, now)).toBe(true);
  expect(isFirstRequestOrWaitOverdue(a, false, now - 1)).toBe(false);
  expect(isFirstRequestOrWaitOverdue(a, true, now)).toBe(false);
  // It works, then waits: its own wait keeps it, even once run out (its next turn is due); the agent service's default does not.
  const own = { ...a, wait_is_default: 0, wait_reason: "his quote" };
  expect(isFirstRequestOrWaitOverdue(own, false, now)).toBe(false);
  // The wait it opened with is not its own.
  expect(
    isFirstRequestOrWaitOverdue(
      { ...own, wait_reason: FIRST_TURN_WAIT },
      false,
      now
    )
  ).toBe(true);
  expect(
    isFirstRequestOrWaitOverdue({ ...a, first_begun_at: null }, false, now)
  ).toBe(false);
  expect(
    isFirstRequestOrWaitOverdue(
      { ...a, opened_by: "owner" as const },
      false,
      now
    )
  ).toBe(false);
  expect(
    isFirstRequestOrWaitOverdue(
      { ...a, closed_at: "2026-11-18T09:00:00.000Z" },
      false,
      now
    )
  ).toBe(false);
});
