import { expect, test } from "bun:test";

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

test("c1-reply-owed-default-agent: selectWorkerOf: ownerPick, active lastWorker, single project owner, else new worker; excludes system roles", () => {
  const standing = [
    {
      id: "agt_000000000000",
      name: "Main",
      role: "main",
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
  ] as const;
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
  // When a new worker cannot be made (cap reached, no runtime chosen, or scope refuses that runtime),
  // the scope-allowed worker with the fewest open assignments takes it; only with none is the answer `none`.
  // 1. Cap reached.
  expect(pick({ atCap: true, defaultRuntime: "claudeAgent" })).toEqual({
    agent: standing[1],
    kind: "existing",
  });
  expect(
    selectWorkerOf(standing.slice(0, 1))({
      atCap: true,
      defaultRuntime: "claudeAgent",
    })
  ).toEqual({ kind: "none", reason: "cap_reached" });
  // A project's idle owner never takes a matter of another project, whatever stops a new worker.
  const owner = { ...standing[3], openAssignments: 0, project: "test-shop" };
  for (const need of [
    { atCap: true, defaultRuntime: owner.runtime },
    { allowed: [owner.runtime], defaultRuntime: "other" },
    {},
  ]) {
    expect(selectWorkerOf([owner])(need).kind).toBe("none");
  }
  // 2. No runtime chosen.
  expect(pick({})).toEqual({ agent: standing[1], kind: "existing" });
  expect(selectWorkerOf(standing.slice(0, 1))({})).toEqual({
    kind: "none",
    reason: "no_runtime",
  });
  // 3. Scope refuses the runtime to spawn on.
  const codexWorker = {
    id: "agt_000000000004",
    name: "Codex worker",
    openAssignments: 2,
    role: null,
    runtime: "codex",
  } as const;
  const codexLight = {
    id: "agt_000000000005",
    name: "Codex light",
    openAssignments: 0,
    role: null,
    runtime: "codex",
  } as const;
  expect(
    selectWorkerOf([...standing, codexWorker, codexLight])({
      allowed: ["codex"],
      defaultRuntime: "claudeAgent",
    })
  ).toEqual({ agent: codexLight, kind: "existing" });
  expect(pick({ allowed: ["codex"], defaultRuntime: "claudeAgent" })).toEqual({
    kind: "none",
    reason: "scope_refused",
  });
  expect(pick({ allowed: [], defaultRuntime: "claudeAgent" })).toEqual({
    kind: "none",
    reason: "scope_refused",
  });
});
