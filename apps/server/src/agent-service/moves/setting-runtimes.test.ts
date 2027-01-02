import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { runSelectionOf } from "../../agent-service-reads/agent-selection-read";
import { agentChangeOf } from "../../agent-service-reads/agent-service-read";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import { latestMoveOf } from "../../agent-service-reads/move-read";
import { threadEntriesAskedIn } from "../../agent-service-reads/thread-reads";
import { writeJson } from "../../core/files";
import { AGENT_CHOICES } from "../../core/paths";
import { setSettings } from "../../core/settings";
import * as matterScope from "../../memory/matters/matter-scope";
import { standUp } from "../assignments/role-agents";
import { fakeRuntime } from "../test-support/fake-runtime";
import type { TestAgentService } from "../test-support/test-agent-service";
import { seeding, setup } from "../test-support/test-agent-service";
import { followRuntimeSettings } from "./agent-changes";

// A standing role's selection setting followed (#2668, his word of 9 Dec 2026): a change of instance switches its agent
// as his `hand_over` would; his own switch away from the setting stays.

let t: TestAgentService;
const claude = fakeRuntime();
const roles = (main: string) =>
  setSettings({
    agentService: {
      roleSelections: { main: { instanceId: main, model: "m" } },
    },
  });
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { claude: claude.runtime, pi: t.fake.runtime };
  claude.blocked = undefined;
  roles("pi");
  standUp(t.agentService, "main", "Test main brief.");
});
afterEach(() => setSettings({ agentService: null }));
afterAll(() => setSettings({ agentService: null }));

const agent = () =>
  agentInRole(t.agentService.db, "main") ?? { id: "", runtime: "" };
const moveOf = () => latestMoveOf(t.agentService.db, { agent: agent().id });

// Regression case setting-runtime-switches-standing: on 8 Dec 2026 a changed `roleRuntimes` left the running main
// session on its old runtime.
test("setting-runtime-switches-standing: first seen is only recorded; a change switches the standing agent once; his own switch away stays", async () => {
  await followRuntimeSettings(t.agentService);
  expect(moveOf()).toBeNull();

  roles("claude");
  await followRuntimeSettings(t.agentService);
  const m = moveOf();
  expect(m?.to_runtime).toBe("claude");
  expect(agentChangeOf(t.agentService.db, m?.ask ?? "")?.error).toBeNull();

  // Unchanged since: nothing more, whatever runtime the agent is on (his own switch away included).
  seeding(t.agentService.db).run(
    "update agent set runtime = 'pi' where id = ?",
    [agent().id]
  );
  await followRuntimeSettings(t.agentService);
  expect(moveOf()?.ask).toBe(m?.ask ?? "");
});

test("a blocked runtime refuses the switch once, never retried", async () => {
  await followRuntimeSettings(t.agentService);
  claude.blocked = "not signed in";
  roles("claude");
  await followRuntimeSettings(t.agentService);
  const m = moveOf();
  expect(agentChangeOf(t.agentService.db, m?.ask ?? "")?.error).toBeTruthy();
  await followRuntimeSettings(t.agentService);
  expect(moveOf()?.ask).toBe(m?.ask ?? "");
  // He changed a setting, so no answer tells him: his thread does, once.
  expect(
    threadEntriesAskedIn(t.agentService.db, "", "9999").map((e) => e.answer)
  ).toEqual([
    "“Ask Life” couldn’t switch to Claude, so it stays on OpenRouter. Claude can’t run on your computer right now.",
  ]);
});

// His built-in defaults fill what he left unset at each start, never a move: a catalog that changes under no setting of
// his leaves a standing agent where it runs.
test("with no selection of his, a catalog change never moves the standing agent", async () => {
  const listing = (instanceId: string, model: string, option: string) => ({
    at: new Date().toISOString(),
    instances: [
      {
        driver: instanceId,
        instanceId,
        label: instanceId,
        models: [
          {
            id: model,
            name: model,
            options: [
              {
                id: option,
                label: "Effort",
                role: "reasoning",
                type: "select",
                values: [{ id: "medium", label: "medium" }],
              },
            ],
          },
        ],
      },
    ],
  });
  setSettings({ agentService: {} });
  try {
    writeJson(
      AGENT_CHOICES,
      listing("claudeAgent", "claude-opus-5-5", "effort")
    );
    await followRuntimeSettings(t.agentService);
    writeJson(
      AGENT_CHOICES,
      listing("codex", "gpt-6.3-astra", "reasoningEffort")
    );
    await followRuntimeSettings(t.agentService);
    expect(moveOf()).toBeNull();
    expect(agent().runtime).toBe("pi");
  } finally {
    rmSync(AGENT_CHOICES, { force: true });
  }
});

test("an explicit setup retry moves a standing main once the chosen account is ready", async () => {
  t.agentService.runtimes.codex = claude.runtime;
  setSettings({ agentService: { setupProvider: "codex" } });
  claude.blocked = "signed out";
  await followRuntimeSettings(t.agentService);
  expect(moveOf()).toBeNull();
  claude.blocked = undefined;
  await followRuntimeSettings(t.agentService);
  expect(moveOf()?.to_runtime).toBe("codex");
});

test("a completed hand-over of main outranks setup, never a pending or failed one", async () => {
  const { db } = t.agentService;
  t.agentService.runtimes.codex = claude.runtime;
  setSettings({ agentService: { setupProvider: "codex" } });
  await followRuntimeSettings(t.agentService);
  const a = agentInRole(db, "main");
  if (!a) {
    throw new Error("missing main agent");
  }
  const after = { ...a, runtime: "claude" };
  const current = () => runSelectionOf(after, undefined, { db, id: a.id });
  expect(current().setupProvider).toBe("codex");
  seeding(db).run(
    "insert into move(ask, agent_id, to_runtime, asked_at) select 'pick', ?, 'claude', seen_at from role_runtime_seen where role = 'main'",
    [a.id]
  );
  expect(current().setupProvider).toBe("codex");
  seeding(db).run("update move set moved_at = asked_at where ask = 'pick'");
  expect(current().setupProvider).toBeUndefined();
  expect(current().instanceId).toBe("claude");
  seeding(db).run("update move set failed = 'refused' where ask = 'pick'");
  expect(current().setupProvider).toBe("codex");
});

test("followRuntimeSettings moves every active roleless worker to defaultSelection, one with its own model included, never a stopped one", async () => {
  const { db } = t.agentService;
  t.agentService.runtimes.codex = claude.runtime;
  seeding(db).run(
    "insert into agent(id, brief, runtime, folder, model, options, status, role, created_at) values ('w_default', 'b', 'claudeAgent', '/tmp', null, null, 'active', null, '2026-12-21T00:00:00.000Z')"
  );
  seeding(db).run(
    "insert into agent(id, brief, runtime, folder, model, options, status, role, created_at) values ('w_override', 'b', 'claudeAgent', '/tmp', 'claude-opus-5-5', null, 'active', null, '2026-12-21T00:00:00.000Z')"
  );
  seeding(db).run(
    "insert into agent(id, brief, runtime, folder, model, options, status, role, created_at) values ('w_stopped', 'b', 'claudeAgent', '/tmp', null, null, 'stopped', null, '2026-12-21T00:00:00.000Z')"
  );
  // One holding work its area keeps from the new AI stays.
  seeding(db).run(
    "insert into agent(id, brief, runtime, folder, model, options, status, role, created_at) values ('w_scoped', 'b', 'claudeAgent', '/tmp', null, null, 'active', null, '2026-12-21T00:00:00.000Z')"
  );
  seeding(db).run(
    "insert into assignment (id, agent_id, matter_id, opened_at, opened_by, wait_until) values ('asg_scoped', 'w_scoped', 'matter_scoped', '', 'owner', '')"
  );
  const scopeRead = spyOn(matterScope, "readScopeOfMatter").mockReturnValue([
    "area:work",
  ]);
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      scopes: { "area:work": { allowed: ["claudeAgent"] } },
    },
  });
  await followRuntimeSettings(t.agentService);
  scopeRead.mockRestore();
  const moves = db
    .query<{ agent_id: string; to_runtime: string }, []>(
      "select agent_id, to_runtime from move where agent_id in ('w_default', 'w_override', 'w_stopped', 'w_scoped')"
    )
    .all();
  expect(moves).toEqual([
    { agent_id: "w_default", to_runtime: "codex" },
    { agent_id: "w_override", to_runtime: "codex" },
  ]);
});

// Regression case worker-setting-refused-told: a worker's switch refused by another move was marked seen and never told.
test("worker-setting-refused-told: a worker or main busy with another move is told once; one already on its way there is not", async () => {
  const { db } = t.agentService;
  t.agentService.runtimes.codex = claude.runtime;
  await followRuntimeSettings(t.agentService);
  const main = agent().id;
  for (const id of ["w_busy", "w_going"]) {
    seeding(db).run(
      "insert into agent(id, brief, runtime, folder, status, name, created_at) values (?, 'b', 'claudeAgent', '/tmp', 'active', ?, '2026-12-21T00:00:00.000Z')",
      [id, id]
    );
  }
  const underWay = (ask: string, id: string, to: string, matter?: string) => {
    seeding(db).run(
      "insert into move(ask, agent_id, assignment_id, to_runtime, asked_at) values (?, ?, ?, ?, '2026-12-21T00:00:00.000Z')",
      [ask, id, matter ?? null, to]
    );
    seeding(db).run(
      "insert into agent_change(ask, agent_id, applied_at) values (?, ?, '2026-12-21T00:00:00.000Z')",
      [ask, id]
    );
  };
  underWay("busy", "w_busy", "pi", "asg_other");
  underWay("going", "w_going", "codex");
  underWay("main_going", main, "codex");
  setSettings({
    agentService: { defaultSelection: { instanceId: "codex", model: "m" } },
  });
  await followRuntimeSettings(t.agentService);
  await followRuntimeSettings(t.agentService);
  expect(threadEntriesAskedIn(db, "", "9999").map((e) => e.answer)).toEqual([
    "“w_busy” couldn’t switch to Codex, so it stays on Claude. A move is already under way.",
  ]);
  expect(latestMoveOf(db, { agent: "w_going" })?.ask).toBe("going");
  expect(moveOf()?.ask).toBe("main_going");
});
