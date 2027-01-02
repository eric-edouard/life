import { expect, test } from "bun:test";

import { agentForMatterOf } from "../needs-owner/matter-list";
import type { AgentHold } from "./held-matters";
import { isHeldOf, MATTER_OVER_OUTCOME, selectWorkerOf } from "./held-matters";

// The one rule of "held", for automatic assignment and Start alike. Made-up steps and agents.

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

test("selectWorkerOf: ownerPick, active lastWorker, single project owner, else new worker; excludes system roles", () => {
  const standing = [
    {
      id: "agt_000000000000",
      name: "Main",
      role: "main" as const,
      runtime: "claudeAgent",
    },
    {
      id: "agt_000000000001",
      name: "General",
      openAssignments: 3,
      role: null,
      runtime: "claudeAgent",
    },
    {
      id: "agt_000000000002",
      name: "Shop owner",
      openAssignments: 1,
      project: "test-shop",
      role: null,
      runtime: "claudeAgent",
    },
    {
      id: "agt_000000000003",
      name: "Farm owner",
      openAssignments: 0,
      project: "test-farm",
      role: null,
      runtime: "claudeAgent",
    },
  ];
  const pick = selectWorkerOf(standing);
  // Owner pick wins while active; system role ignored.
  expect(
    pick({ defaultRuntime: "claudeAgent", ownerPick: "agt_000000000001" })
  ).toEqual({ agent: standing[1], kind: "existing" });
  expect(
    pick({ defaultRuntime: "claudeAgent", ownerPick: "agt_000000000000" })
  ).toEqual({ kind: "new", runtime: "claudeAgent" });
  // Active lastWorker is reused while allowed by scope; inactive/stopped/ended falls through.
  expect(
    pick({ defaultRuntime: "claudeAgent", lastWorker: "agt_000000000001" })
  ).toEqual({ agent: standing[1], kind: "existing" });
  expect(
    pick({
      allowed: ["codex"],
      defaultRuntime: "codex",
      lastWorker: "agt_000000000001",
    })
  ).toEqual({ kind: "new", runtime: "codex" });
  expect(
    pick({ defaultRuntime: "claudeAgent", lastWorker: "agt_999999999999" })
  ).toEqual({ kind: "new", runtime: "claudeAgent" });
  // Single owned project goes to its owner; two owned projects or no project spawns a new worker.
  expect(
    pick({ defaultRuntime: "claudeAgent", projects: ["test-shop"] })
  ).toEqual({ agent: standing[2], kind: "existing" });
  expect(
    pick({
      defaultRuntime: "claudeAgent",
      projects: ["test-shop", "unowned-project"],
    })
  ).toEqual({ agent: standing[2], kind: "existing" });
  expect(
    pick({
      defaultRuntime: "claudeAgent",
      projects: ["test-shop", "test-farm"],
    })
  ).toEqual({ kind: "new", runtime: "claudeAgent" });
  expect(pick({ defaultRuntime: "claudeAgent", projects: [] })).toEqual({
    kind: "new",
    runtime: "claudeAgent",
  });
  // Scope refusal refuses instead of spawning on a disallowed runtime.
  expect(pick({ allowed: ["codex"], defaultRuntime: "claudeAgent" })).toEqual({
    kind: "none",
    reason: "scope_refused",
  });
  expect(pick({ allowed: [], defaultRuntime: "claudeAgent" })).toEqual({
    kind: "none",
    reason: "scope_refused",
  });
  // No runtime configured.
  expect(pick({})).toEqual({ kind: "none", reason: "no_runtime" });
  // At cap, the scope-allowed worker with the fewest open assignments takes it.
  expect(pick({ atCap: true, defaultRuntime: "claudeAgent" })).toEqual({
    agent: standing[3],
    kind: "existing",
  });
  expect(
    selectWorkerOf(standing.slice(0, 1))({
      atCap: true,
      defaultRuntime: "claudeAgent",
    })
  ).toEqual({ kind: "none", reason: "cap_reached" });
});

test("agentForMatterOf threads lastWorker, projects and defaultRuntime through selectWorkerOf", () => {
  const standing = [
    {
      id: "agt_000000000001",
      name: "Last",
      role: null,
      runtime: "claudeAgent",
    },
    {
      id: "agt_000000000002",
      name: "Shop owner",
      project: "test-shop",
      role: null,
      runtime: "claudeAgent",
    },
  ];
  const project = (id: string) =>
    ({ id, repos: [], status: "active" }) as never;
  const take = agentForMatterOf(
    standing,
    { projects: [project("test-shop"), project("test-farm")] },
    (id) => (id === "matter_prev" ? "agt_000000000001" : undefined),
    { defaultRuntime: "claudeAgent" }
  );
  expect(take({ id: "matter_prev", projects: [] })).toEqual({
    agent: standing[0],
    kind: "existing",
  });
  expect(take({ id: "matter_shop", projects: ["test-shop"] })).toEqual({
    agent: standing[1],
    kind: "existing",
  });
  expect(take({ id: "matter_new", projects: ["test-farm"] })).toEqual({
    kind: "new",
    runtime: "claudeAgent",
  });
  expect(take({ id: "matter_prev", projects: [] }, "agt_000000000002")).toEqual(
    {
      agent: standing[1],
      kind: "existing",
    }
  );
});
