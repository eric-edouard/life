import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";

import {
  agentSelectionOf,
  runtimeOf,
} from "../../agent-service-reads/agent-selection-read";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import { clock } from "../../core/clock";
import { writeJson } from "../../core/files";
import { AGENT_CHOICES, AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { agentsNow } from "../../host/agents/agents-now";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { AgentChange } from "../../records/registered-agent";
import { movedLinesOf } from "../moves/moved-lines";
import { runtimeFor, startBlockOf } from "../runtimes/runtime-for";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { insertAgent } from "../store/agent-session-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { seeding } from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { readMainBrief, rulesOf } from "./agent-packet";
import { openAssignment } from "./assignment-writes";
import {
  readWorkerBrief,
  roleAssignmentOf,
  roleStartBlockOf,
  standUp,
} from "./role-agents";
import { sessionAgentFor } from "./session-agent";

// A runtime per role (`agentService.roleRuntimes`): a standing role's agent starts on its role's runtime; a role left out takes
// the agent service's default. Made-up briefs.

let agentService: AgentService;

beforeAll(() => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "pi", model: "default" },
      roleSelections: { main: { instanceId: "claude", model: "default" } },
    },
  });
  agentService = {
    db: openAgentServiceStore(),
    runtimes: { pi: fakeRuntime().runtime },
  };
});

afterAll(() => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  setSettings({ agentService: null });
});

test("a role takes its own selection from the settings, and workers take the agent service's default", async () => {
  // Claude not driven: main refuses visibly, never another runtime in its place.
  expect(await roleStartBlockOf(agentService, "main", () => "")).toBe(
    "claude is not an instance the agent service runs: pick another in Settings › AI usage"
  );
  agentService.runtimes.claude = fakeRuntime().runtime;
  roleAssignmentOf(agentService, "main", "answer his words", undefined);
  expect(agentInRole(agentService.db, "main")?.runtime).toBe("claude");
  expect(runtimeOf({})).toBe("pi");
});

// #2443: no Personal role; a change naming a role is refused, while `project` starts a lasting project owner.
test("a change naming a role is refused by its schema, while project is accepted", () => {
  expect(
    AgentChange.safeParse({ action: "start", role: "personal" }).success
  ).toBe(false);
  expect(
    AgentChange.safeParse({ action: "start", project: "test-shop" }).success
  ).toBe(true);
  expect(AgentChange.safeParse({ action: "start" }).success).toBe(true);
});

test("the main session stands from the agent service's start: an agent row with no assignment, so no turn; once; none after one never began; a finished one stands again", () => {
  const { db } = agentService;
  seeding(db).run("delete from assignment");
  seeding(db).run("delete from agent");
  const stand = () => {
    standUp(agentService, "main", "answer his words");
  };
  stand();
  stand();
  const rows = () =>
    db
      .query<{ id: string; role: string; status: string }, []>(
        "select id, role, status from agent order by created_at"
      )
      .all();
  expect(rows().map((r) => [r.role, r.status])).toEqual([["main", "active"]]);
  expect(db.query("select count(*) as n from assignment").get()).toMatchObject({
    n: 0,
  });
  // A main session whose first turn never began: none again until a new ask (`roleStartBlockOf`); one that finished: again.
  const mainId = agentInRole(db, "main")?.id ?? "";
  seeding(db).run(
    "insert into assignment (id, agent_id, opened_at, opened_by, why_not_started, closed_at) values ('asg_t', ?, ?, 'owner', 'never began', ?)",
    [mainId, clock().toISOString(), clock().toISOString()]
  );
  seeding(db).run(
    "update agent set status = 'ended', ended_at = ? where id = ?",
    [clock().toISOString(), mainId]
  );
  stand();
  expect(agentInRole(db, "main")?.id).toBe(mainId);
  seeding(db).run(
    "update assignment set why_not_started = null where id = 'asg_t'"
  );
  stand();
  expect(agentInRole(db, "main")).toMatchObject({ status: "active" });
  expect(agentInRole(db, "main")?.id).not.toBe(mainId);
});

test("a standing role's session is titled by its role until he names it; a nameless worker is titled Worker, never its brief", () => {
  const a = agentInRole(agentService.db, "main");
  expect(a && sessionAgentFor(agentService.db, a).title).toBe("Ask Life");
  expect(
    a && sessionAgentFor(agentService.db, { ...a, name: "Mine" }).title
  ).toBe("Mine");
  const { id: workerId } = insertAgent(agentService.db, {
    brief: "You are one of the owner's agents: secret worker brief",
    runtime: "pi",
  });
  const w = agentOf(agentService.db, workerId);
  const workerTitle = w && sessionAgentFor(agentService.db, w).title;
  expect(workerTitle).toMatch(/^Worker · since \d+ \w+$/u);
  expect(workerTitle).not.toContain("secret worker brief");
});

test("case agent-service-runtime-selector-isolation: the main session uses readMainBrief and the effort of its options; runtimeFor looks up registered runtimes only", () => {
  const a = agentInRole(agentService.db, "main");
  const { id: workerId } = insertAgent(agentService.db, {
    brief: "worker brief",
    runtime: "pi",
  });
  const w = agentOf(agentService.db, workerId);
  if (!(a && w)) {
    throw new Error("no agents");
  }
  const mainSession = sessionAgentFor(agentService.db, a);
  expect(mainSession).toMatchObject({
    isMainSession: true,
    rules: rulesOf(a, true),
  });
  expect(mainSession.rules).toStartWith(readMainBrief());
  const high = sessionAgentFor(agentService.db, {
    ...a,
    options: JSON.stringify([{ id: "effort", value: "high" }]),
  });
  expect(high.selection.options).toEqual([{ id: "effort", value: "high" }]);
  expect(sessionAgentFor(agentService.db, w).isMainSession).toBeUndefined();
  expect(runtimeFor(agentService, a.runtime)).toBe(
    agentService.runtimes[a.runtime]
  );
  expect(runtimeFor(agentService, "missing-runtime")).toBeUndefined();
});

// Regression case main-session-quick: the main session kept its default reasoning through the T3 selection; his default is
// medium (his words of 19 Dec 2026), no longer low.
test("the main session runs at medium reasoning when nothing he set names one and T3 offers it; workers and his own pick never change", () => {
  const a = agentInRole(agentService.db, "main");
  if (!a) {
    throw new Error("no main session");
  }
  const option = (values: string[]) => ({
    id: "effort",
    label: "Effort",
    role: "reasoning" as const,
    type: "select" as const,
    values: values.map((id) => ({ id, label: id })),
  });
  writeJson(AGENT_CHOICES, {
    at: clock().toISOString(),
    instances: [
      {
        driver: "claude",
        instanceId: "claude",
        label: "Made-up",
        models: [
          {
            id: "default",
            name: "Default",
            options: [option(["low", "medium", "high"])],
          },
          { id: "terse", name: "Terse", options: [option(["high"])] },
        ],
      },
    ],
  });
  try {
    const quick = sessionAgentFor(agentService.db, a);
    expect(quick.selection.options).toEqual([
      { id: "effort", value: "medium" },
    ]);
    // His agents' page shows what it runs on, the quick reasoning included.
    expect(
      agentsNow(agentService.db, clock().getTime()).find((n) => n.id === a.id)
        ?.options
    ).toEqual([{ id: "effort", value: "medium" }]);
    const his = sessionAgentFor(agentService.db, {
      ...a,
      options: JSON.stringify([{ id: "effort", value: "high" }]),
    });
    expect(his.selection.options).toEqual([{ id: "effort", value: "high" }]);
    // A model T3 offers no `medium` for runs as he set it, never with an option T3 would refuse.
    const terse = sessionAgentFor(agentService.db, { ...a, model: "terse" });
    expect(terse.selection.options).toBeUndefined();
    const worker = sessionAgentFor(agentService.db, { ...a, role: null });
    expect(worker.selection.options).toBeUndefined();
  } finally {
    rmSync(AGENT_CHOICES, { force: true });
  }
});

test("his model and effort for an instance (instanceDefaults) reach an agent on it that names none; its own and its setting's win", () => {
  const before = settings().agentService;
  setSettings({
    agentService: {
      ...before,
      instanceDefaults: {
        pi: {
          model: "made-up-pi",
          options: [{ id: "thinking", value: "high" }],
        },
        studio: {
          model: "made-up-studio",
          options: [{ id: "depth", value: "deep" }],
        },
      },
    },
  });
  try {
    const of = (
      runtime: string,
      own: { model?: string; options?: string } = {}
    ) =>
      agentSelectionOf({
        model: own.model ?? null,
        options: own.options ?? null,
        role: null,
        runtime,
      });
    expect(of("studio")).toEqual({
      instanceId: "studio",
      model: "made-up-studio",
      options: [{ id: "depth", value: "deep" }],
    });
    expect(of("studio", { model: "own" }).model).toBe("own");
    // The default selection names pi with its own model: that setting wins over the instance's.
    expect(of("pi")).toEqual({
      instanceId: "pi",
      model: "default",
      options: [{ id: "thinking", value: "high" }],
    });
  } finally {
    setSettings({ agentService: before ?? null });
  }
});

test("a fresh install with no agent choice: no main session stands and a start is refused visibly; an unknown instance refuses too", async () => {
  setSettings({ agentService: {} });
  const { db } = agentService;
  seeding(db).run("delete from assignment");
  seeding(db).run("delete from agent");
  standUp(agentService, "main", "answer his words");
  expect(agentInRole(db, "main")).toBeNull();
  expect(runtimeOf({})).toBeUndefined();
  expect(
    roleAssignmentOf(agentService, "main", "answer his words", undefined)
  ).toMatchObject({
    why: expect.stringContaining("no agent choice is set") as unknown,
  });
  expect(await startBlockOf(agentService, {})).toContain(
    "no agent choice is set"
  );
  expect(await startBlockOf(agentService, { runtime: "unknownInstance" })).toBe(
    "unknownInstance is not an instance the agent service runs: pick another in Settings › AI usage"
  );
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "pi", model: "default" },
      roleSelections: { main: { instanceId: "claude", model: "default" } },
    },
  });
});

// Cases fallback-keeps-model and old-move-not-fallback, under the owner's 19 Dec 2026 ruling (no fallback): his chosen
// model and options are never lost to a blocked instance, and no turn is ever told it came back from a fallback.
test("fallback-keeps-model: a blocked instance stays blocked, never another in its place, his model and options kept", async () => {
  const codex = fakeRuntime();
  codex.blocked = "codex is signed out";
  const pi = fakeRuntime();
  const d: AgentService = {
    db: agentService.db,
    runtimes: { codex: codex.runtime, pi: pi.runtime },
  };
  expect(await startBlockOf(d, { runtime: "codex" })).toBe(codex.blocked);
  const options = [{ id: "reasoningEffort", value: "high" }];
  const { id } = insertAgent(d.db, {
    brief: "a task",
    model: "made-up-model",
    options,
    runtime: "codex",
  });
  openAssignment(d, id, { openedBy: "owner", said: "Test: do it" });
  await wakeDue(d);
  expect(agentOf(d.db, id)).toMatchObject({
    model: "made-up-model",
    options: JSON.stringify(options),
    runtime: "codex",
  });
  expect(pi.said).toEqual([]);
  expect(codex.said).toEqual([]);
});

test("old-move-not-fallback: a turn is told only of a move at his word, never of a trip home", () => {
  expect(movedLinesOf(agentService, null)).toEqual([]);
  expect(movedLinesOf(agentService, "ask_unknown")).toEqual([]);
});

// The loop guard (`roleStartBlockOf` for `"worker"`): a worker whose first turn never began is not registered again until a newer
// orphan ask comes.
test("an ended worker that never began blocks a new one until an ask newer than its end", async () => {
  const { db } = agentService;
  seeding(db).run("update agent set status = 'ended' where status <> 'ended'");
  const { id } = insertAgent(db, {
    brief: readWorkerBrief(),
    runtime: "pi",
  });
  const endedAt = "2026-12-06T10:00:00.000Z";
  seeding(db).run(
    "insert into assignment (id, agent_id, opened_at, opened_by, why_not_started, closed_at) values ('asg_loop', ?, ?, 'owner', 'never began', ?)",
    [id, endedAt, endedAt]
  );
  seeding(db).run(
    "update agent set status = 'ended', ended_at = ? where id = ?",
    [endedAt, id]
  );
  expect(await roleStartBlockOf(agentService, "worker", () => endedAt)).toBe(
    "the worker did not start (never began); what comes next tries again"
  );
  expect(
    await roleStartBlockOf(
      agentService,
      "worker",
      () => "2026-12-06T09:00:00.000Z"
    )
  ).toContain("did not start");
  expect(
    await roleStartBlockOf(
      agentService,
      "worker",
      () => "2026-12-06T10:00:01.000Z"
    )
  ).toBeUndefined();
});

test("effectless standing owner instructions reach both main-session and matter worker sessions via inForce", () => {
  rmSync(INSTRUCTIONS, { force: true });
  try {
    appendOwnerInstruction({
      said: "Whenever I ask for code changes, follow my coding workflow",
      scope: "all",
      text: "Whenever Test asks for code changes, follow Test's coding workflow",
    });
    standUp(agentService, "main", "answer his words");
    const main = agentInRole(agentService.db, "main");
    const { id: workerId } = insertAgent(agentService.db, {
      brief: "Handle matter work",
      runtime: "pi",
    });
    const worker = agentOf(agentService.db, workerId);
    if (!(main && worker)) {
      throw new Error("missing agents");
    }
    const mainSession = sessionAgentFor(agentService.db, main);
    const workerSession = sessionAgentFor(agentService.db, worker);
    expect(mainSession.inForce).toContain(
      "Whenever Test asks for code changes, follow Test's coding workflow"
    );
    expect(workerSession.inForce).toContain(
      "Whenever Test asks for code changes, follow Test's coding workflow"
    );
  } finally {
    rmSync(INSTRUCTIONS, { force: true });
  }
});
