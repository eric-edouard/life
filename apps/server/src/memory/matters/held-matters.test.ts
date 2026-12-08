import { expect, test } from "bun:test";
import {
  type AgentHold,
  isHeldOf,
  MATTER_OVER_OUTCOME,
  selectWorkerOf,
} from "./held-matters";
import { agentForMatterOf } from "./matter-list";

// The one rule of "held", for the hand-out and the new matter check alike. Made-up steps and agents.

const END = "2026-11-10T09:00:00.000Z";
const BEFORE = "2026-11-09T09:00:00.000Z";
const AFTER = "2026-11-11T09:00:00.000Z";
const hold = (over: Partial<AgentHold> = {}): AgentHold => ({
  agent: "agt_000000000001",
  closedAt: END,
  openedBy: "desk",
  outcome: "nothing left for me",
  status: "ended",
  step: "obs_h1",
  whyNotStarted: null,
  ...over,
});
const matter = (newest: string) => ({
  steps: [
    { at: BEFORE, ref: "obs_h1" },
    { at: newest, ref: "obs_h2" },
  ],
});
const isHeld = (h: AgentHold, newest = BEFORE) =>
  Boolean(isHeldOf([h])(matter(newest)));

test("an active or stopped agent holds its matter, however new its steps", () => {
  expect(isHeld(hold({ closedAt: null }), AFTER)).toBe(true);
});

// Finding 3 of the action pipeline review (20 Nov 2026): a try was remembered for 7 days only, so a matter nobody moved
// was handed out again a week later and he was asked the same thing twice.
test("an ended agent holds its matter until it has a step newer than its end, however long ago it ended", () => {
  expect(isHeld(hold())).toBe(true);
  expect(isHeld(hold(), END)).toBe(true);
  expect(isHeld(hold(), AFTER)).toBe(false);
  expect(isHeld(hold({ openedBy: "owner" }))).toBe(true);
});

test("an agent ended because its matter looked over holds nothing", () => {
  expect(isHeld(hold({ outcome: MATTER_OVER_OUTCOME }))).toBe(false);
});

test("one he asked for that never began holds nothing; a hand-out that never began holds like a try", () => {
  expect(isHeld(hold({ openedBy: "owner", whyNotStarted: "test" }))).toBe(
    false
  );
  expect(isHeld(hold({ whyNotStarted: "test" }))).toBe(true);
  expect(isHeld(hold({ whyNotStarted: "test" }), AFTER)).toBe(false);
});

test("an anchor on another matter's step holds nothing here", () => {
  expect(isHeld(hold({ closedAt: null, step: "obs_other" }))).toBe(false);
});

test("the rule returns the hold that holds, with its agent and status, or undefined", () => {
  const h = hold({ closedAt: null, status: "stopped" });
  expect(isHeldOf([h])(matter(AFTER))).toBe(h);
  expect(
    isHeldOf([hold({ outcome: MATTER_OVER_OUTCOME })])(matter(BEFORE))
  ).toBe(undefined);
});

test("direct matter_id hold matches by matter id without anchors and ignores other matters", () => {
  const h = hold({ closedAt: null, matterId: "matter_a", step: null });
  expect(
    isHeldOf([h])({ id: "matter_a", steps: [{ at: AFTER, ref: "obs_other" }] })
  ).toBe(h);
  expect(
    isHeldOf([h])({ id: "matter_b", steps: [{ at: AFTER, ref: "obs_h1" }] })
  ).toBeUndefined();
});

test("selectWorkerOf picks by step capability and owner pick, excluding system roles", () => {
  const standing = [
    {
      id: "agt_000000000000",
      name: "Main",
      role: "main" as const,
    },
    {
      canCode: false,
      id: "agt_000000000001",
      name: "General",
      role: null,
    },
    {
      canCode: true,
      id: "agt_000000000002",
      name: "Coder",
      role: null,
    },
  ];
  const pick = selectWorkerOf(standing);
  expect(pick({ needsCoding: false })?.id).toBe("agt_000000000001");
  expect(pick({ needsCoding: true })?.id).toBe("agt_000000000002");
  expect(pick({ needsCoding: false, ownerPick: "agt_000000000002" })?.id).toBe(
    "agt_000000000002"
  );
  // Owner pick of a system role is ignored.
  expect(pick({ needsCoding: false, ownerPick: "agt_000000000000" })?.id).toBe(
    "agt_000000000001"
  );
  expect(
    selectWorkerOf(standing.slice(0, 1))({ needsCoding: false })
  ).toBeUndefined();
});

// Regression (c1-reply-owed-default-agent, #2443): with no worker of a role, reply-owed and non-coding matters still
// route cleanly to the default registered agent (never no_agent), while coding steps route to a coding-capable profile.
test("c1-reply-owed-default-agent: with no agent of a role, reply-owed matters route to the default registered agent and coding projects pick a coding-capable profile", () => {
  const standing = [
    {
      canCode: false,
      id: "agt_000000000001",
      name: "Default",
      role: null,
    },
    {
      canCode: true,
      id: "agt_000000000002",
      name: "Coder",
      role: null,
    },
  ];
  const project = (id: string, repos: string[]) =>
    ({ id, repos, status: "active" }) as never;
  const take = agentForMatterOf(standing, {
    projects: [
      project("test-shop", ["test-shop-app"]),
      project("test-farm", []),
    ],
  });
  // No agent of a role exists; reply-owed matter with no project still gets a drafter (the default registered agent).
  expect(take({ projects: [] })).toBe("agt_000000000001");
  // Non-repo project context also goes to the default registered agent.
  expect(take({ projects: ["test-farm"] })).toBe("agt_000000000001");
  // Repo-backed project routes to a coding-capable registered agent.
  expect(take({ projects: ["test-shop"] })).toBe("agt_000000000002");
  // The same picks straight from selectWorkerOf, his pick winning.
  const select = selectWorkerOf(standing);
  expect(select()?.id).toBe("agt_000000000001");
  expect(select({ needsCoding: true })?.id).toBe("agt_000000000002");
  expect(select({ ownerPick: "agt_000000000002" })?.id).toBe(
    "agt_000000000002"
  );
});
