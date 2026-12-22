import { expect, test } from "bun:test";

import { agentForMatterOf } from "../needs-owner/matter-list";
import type { AgentHold } from "./held-matters";
import { isHeldOf, MATTER_OVER_OUTCOME, selectWorkerOf } from "./held-matters";

// The one rule of "held", for automatic assignment and the new matter check alike. Made-up steps and agents.

const END = "2026-11-10T09:00:00.000Z";
const BEFORE = "2026-11-09T09:00:00.000Z";
const AFTER = "2026-11-11T09:00:00.000Z";
const hold = (over: Partial<AgentHold> = {}): AgentHold => ({
  agent: "agt_000000000001",
  closedAt: END,
  matterId: "matter_h",
  openedBy: "agent_service",
  outcome: "nothing left for me",
  status: "ended",
  whyNotStarted: null,
  ...over,
});
const matter = (newest: string) => ({
  id: "matter_h",
  steps: [{ at: BEFORE }, { at: newest }],
});
const isHeld = (h: AgentHold, newest = BEFORE) =>
  Boolean(isHeldOf([h])(matter(newest)));

test("an active or stopped agent holds its matter, however new its steps", () => {
  expect(isHeld(hold({ closedAt: null }), AFTER)).toBe(true);
});

// Finding 3 of the action pipeline review (20 Nov 2026): a try was remembered for 7 days only, so a matter nobody moved
// was assigned automatically again a week later and he was asked the same thing twice.
test("an ended agent holds its matter until it has a step newer than its end, however long ago it ended", () => {
  expect(isHeld(hold())).toBe(true);
  expect(isHeld(hold(), END)).toBe(true);
  expect(isHeld(hold(), AFTER)).toBe(false);
  expect(isHeld(hold({ openedBy: "owner" }))).toBe(true);
});

test("an agent ended because its matter looked over holds nothing", () => {
  expect(isHeld(hold({ outcome: MATTER_OVER_OUTCOME }))).toBe(false);
});

test("one he asked for that never began holds nothing; an automatic assignment that never began holds like a try", () => {
  expect(isHeld(hold({ openedBy: "owner", whyNotStarted: "test" }))).toBe(
    false
  );
  expect(isHeld(hold({ whyNotStarted: "test" }))).toBe(true);
  expect(isHeld(hold({ whyNotStarted: "test" }), AFTER)).toBe(false);
});

test("a hold of another matter holds nothing here", () => {
  expect(isHeld(hold({ closedAt: null, matterId: "matter_other" }))).toBe(
    false
  );
});

test("the rule returns the hold that holds, with its agent and status, or undefined", () => {
  const h = hold({ closedAt: null, status: "stopped" });
  expect(isHeldOf([h])(matter(AFTER))).toBe(h);
  expect(
    isHeldOf([hold({ outcome: MATTER_OVER_OUTCOME })])(matter(BEFORE))
  ).toBe(undefined);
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

// Regression (solocal-parity-2026-12-09): a matter whose previous worker closed stays with that worker on restart or
// automatic assignment instead of falling back to the first worker in the list; ownerPick and coding capability still take priority.
test("solocal-parity-2026-12-09: selectWorkerOf and agentForMatterOf prefer lastWorker within the matching capability pool", () => {
  const standing = [
    { canCode: true, id: "agt_000000000001", name: "First", role: null },
    { canCode: false, id: "agt_000000000002", name: "Admin", role: null },
    { canCode: true, id: "agt_000000000003", name: "SecondCoder", role: null },
  ];
  const select = selectWorkerOf(standing);
  // Non-coding matter stays with lastWorker (Admin) instead of falling back to First.
  expect(
    select({ lastWorker: "agt_000000000002", needsCoding: false })?.id
  ).toBe("agt_000000000002");
  // Coding matter skips a non-coding lastWorker, and keeps a coding-capable lastWorker.
  expect(
    select({ lastWorker: "agt_000000000002", needsCoding: true })?.id
  ).toBe("agt_000000000001");
  expect(
    select({ lastWorker: "agt_000000000003", needsCoding: true })?.id
  ).toBe("agt_000000000003");
  // Owner's explicit pick beats lastWorker.
  expect(
    select({
      lastWorker: "agt_000000000002",
      ownerPick: "agt_000000000003",
    })?.id
  ).toBe("agt_000000000003");
  // Inactive/unknown lastWorker falls back to First.
  expect(select({ lastWorker: "agt_999999999999" })?.id).toBe(
    "agt_000000000001"
  );
  // agentForMatterOf threads lastWorker through the same rule.
  const take = agentForMatterOf(standing, { projects: [] }, (id) =>
    id === "matter_admin" ? "agt_000000000002" : undefined
  );
  expect(take({ id: "matter_admin", projects: [] })).toBe("agt_000000000002");
  expect(take({ id: "matter_new", projects: [] })).toBe("agt_000000000001");
});
