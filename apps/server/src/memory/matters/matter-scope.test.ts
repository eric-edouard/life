import { afterEach, expect, test } from "bun:test";

import { setSettings, settings } from "../../core/settings";
import { selectWorkerOf } from "./held-matters";
import {
  scopeOf,
  scopeRecipientsOf,
  scopeRefusalOf,
  scopeSelectionOf,
} from "./matter-scope";

// His agent choices per area or project (`agentService.scopes`): which worker takes a matter and which instances may see
// its work. Made-up areas, projects and agents.

const before = settings().agentService;
afterEach(() => setSettings({ agentService: before ?? null }));

const scopes = (s: NonNullable<NonNullable<typeof before>["scopes"]>) =>
  setSettings({ agentService: { ...before, scopes: s } });

test("a matter's scope: its projects, their areas, then its own areas, most specific first, once each", () => {
  const areaOf = (p: string) => ({ bakery: "work", garden: "home" })[p];
  expect(
    scopeOf(
      { areas: ["home", "health"], projects: ["bakery", "garden"] },
      areaOf
    )
  ).toEqual([
    "project:bakery",
    "project:garden",
    "area:work",
    "area:home",
    "area:health",
  ]);
  expect(scopeOf({}, areaOf)).toEqual([]);
});

test("the most specific choice wins; every allowed list holds, so a program must be in all of them", () => {
  scopes({
    "area:work": {
      allowed: ["claudeAgent", "codex"],
      selection: { instanceId: "claudeAgent" },
    },
    "project:bakery": {
      allowed: ["codex", "pi"],
      selection: { instanceId: "codex", model: "made-up" },
    },
  });
  const scope = ["project:bakery", "area:work"];
  expect(scopeSelectionOf(scope)).toEqual({
    instanceId: "codex",
    model: "made-up",
  });
  expect(scopeSelectionOf(["area:work"])?.instanceId).toBe("claudeAgent");
  expect(scopeRecipientsOf(scope)).toEqual(["codex"]);
  expect(scopeRefusalOf(scope, "codex")).toBeUndefined();
  expect(scopeRefusalOf(scope, "claudeAgent")).toContain(
    "claudeAgent may not see work in project:bakery, area:work"
  );
  // A scope he set nothing for limits nothing.
  expect(scopeRecipientsOf(["area:home"])).toBeUndefined();
  expect(scopeRefusalOf(["area:home"], "pi")).toBeUndefined();
});

test("a matter respects its scope for existing workers and new workers; his own pick still wins", () => {
  const standing = [
    { id: "agt_codex", name: null, role: null, runtime: "codex" },
    { id: "agt_claude", name: null, role: null, runtime: "claudeAgent" },
  ] as const;
  const select = selectWorkerOf(standing);
  // With no lastWorker or project owner, spawns a new worker on the scope's/default runtime.
  expect(select({ defaultRuntime: "codex" })).toEqual({
    kind: "new",
    runtime: "codex",
  });
  expect(select({ runsOn: "claudeAgent" })).toEqual({
    kind: "new",
    runtime: "claudeAgent",
  });
  // Active lastWorker is kept only when its runtime satisfies runsOn and allowed.
  expect(
    select({ allowed: ["claudeAgent", "pi"], lastWorker: "agt_claude" })
  ).toEqual({ agent: standing[1], kind: "existing" });
  expect(select({ lastWorker: "agt_codex", runsOn: "claudeAgent" })).toEqual({
    kind: "new",
    runtime: "claudeAgent",
  });
  expect(select({ allowed: ["claudeAgent"], runsOn: "pi" })).toEqual({
    kind: "none",
    reason: "scope_refused",
  });
  // Owner's explicit pick still wins while active.
  expect(select({ ownerPick: "agt_codex", runsOn: "pi" })).toEqual({
    agent: standing[0],
    kind: "existing",
  });
});
