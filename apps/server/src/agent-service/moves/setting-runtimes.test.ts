import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import {
  agentChangeOf,
  agentInRole,
  agentOf,
} from "../../agent-service-reads/agent-service-read";
import { latestMoveOf } from "../../agent-service-reads/move-read";
import type { RuntimeName } from "../../core/runtimes";
import { setSettings } from "../../core/settings";
import { standUp } from "../assignments/role-agents";
import { fakeRuntime } from "../test-support/fake-runtime";
import type { TestAgentService } from "../test-support/test-agent-service";
import { seeding, setup } from "../test-support/test-agent-service";
import { followRuntimeSettings } from "./agent-changes";

// A standing role's runtime setting followed (#2668, his word of 9 Dec 2026): a change switches its agent as his
// `hand_over` would; his own switch away from the setting stays.

let t: TestAgentService;
const claude = fakeRuntime();
const roles = (main: RuntimeName, caretaker: RuntimeName = "pi") =>
  setSettings({
    desk: { roleRuntimes: { caretaker, main }, runtimes: {} },
  });
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { claude: claude.runtime, pi: t.fake.runtime };
  claude.blocked = undefined;
  roles("pi");
  standUp(t.agentService, "main", "Test main brief.");
  standUp(t.agentService, "caretaker", "Test caretaker brief.");
});
afterEach(() => setSettings({ desk: null }));
afterAll(() => setSettings({ desk: null }));

const agent = (role: "main" | "caretaker") =>
  agentInRole(t.agentService.db, role) ?? { id: "", runtime: "" };
const moveOf = (role: "main" | "caretaker") =>
  latestMoveOf(t.agentService.db, { agent: agent(role).id });

// Regression case setting-runtime-switches-standing: on 8 Dec 2026 a changed `roleRuntimes` left the running main
// session on its old runtime.
test("setting-runtime-switches-standing: first seen is only recorded; a change switches the standing agent once; his own switch away stays", async () => {
  await followRuntimeSettings(t.agentService);
  expect(moveOf("main")).toBeNull();

  roles("claude");
  await followRuntimeSettings(t.agentService);
  const m = moveOf("main");
  expect(m?.to_runtime).toBe("claude");
  expect(agentChangeOf(t.agentService.db, m?.ask ?? "")?.error).toBeNull();
  expect(moveOf("caretaker")).toBeNull();

  // Unchanged since: nothing more, whatever runtime the agent is on (his own switch away included).
  seeding(t.agentService.db).run(
    "update agent set runtime = 'pi' where id = ?",
    [agent("main").id]
  );
  await followRuntimeSettings(t.agentService);
  expect(moveOf("main")?.ask).toBe(m?.ask ?? "");
});

test("a blocked runtime refuses the switch once, never retried", async () => {
  await followRuntimeSettings(t.agentService);
  claude.blocked = "not signed in";
  roles("pi", "claude");
  await followRuntimeSettings(t.agentService);
  const m = moveOf("caretaker");
  expect(agentChangeOf(t.agentService.db, m?.ask ?? "")?.error).toBeTruthy();
  await followRuntimeSettings(t.agentService);
  expect(moveOf("caretaker")?.ask).toBe(m?.ask ?? "");
});

test("a setting changed to the runtime its agent fell back to ends that fallback, with no move", async () => {
  roles("claude");
  await followRuntimeSettings(t.agentService);
  const { id } = agent("main");
  seeding(t.agentService.db).run(
    "insert into runtime_fallback (agent_id, from_runtime, at) values (?, 'claude', '2026-11-18T09:00:00Z')",
    [id]
  );
  roles("pi");
  await followRuntimeSettings(t.agentService);
  expect(moveOf("main")).toBeNull();
  expect(agentOf(t.agentService.db, id)?.runtime).toBe("pi");
  expect(
    t.agentService.db
      .query("select 1 from runtime_fallback where agent_id = ?")
      .get(id)
  ).toBeNull();
});
