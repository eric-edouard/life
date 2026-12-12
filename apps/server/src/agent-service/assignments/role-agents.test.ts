import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setSystemTime,
  test,
} from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import {
  agentInRole,
  agentOf,
  currentAssignmentOf,
  runtimeOf,
} from "../../agent-service-reads/agent-service-read";
import {
  parkedSessionOf,
  runtimeFallbackOf,
} from "../../agent-service-reads/move-read";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { AgentChange } from "../../records/registered-agent";
import { writeRuntimeBlocks } from "../moves/agent-moves";
import { movedLinesOf } from "../moves/moved-lines";
import {
  applyRuntimeFallbackIfNeeded,
  returnFromFallbacks,
  runtimeFor,
  startBlockOf,
  switchAgentRuntime,
} from "../runtimes/runtime-fallback";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { seeding } from "../test-support/test-agent-service";
import { readMainBrief } from "./agent-packet";
import { insertAgent, openAssignment } from "./assignment-writes";
import {
  readWorkerBrief,
  roleAssignmentOf,
  roleStartBlockOf,
  standUp,
  workerStartBlockOf,
} from "./role-agents";
import { sessionAgentFor } from "./session-agent";

// A runtime per role (`desk.roleRuntimes`): a standing role's agent starts on its role's runtime; a role left out takes
// the agent service's default. Made-up briefs.

let agentService: AgentService;

beforeAll(() => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  setSettings({
    desk: {
      defaultRuntime: "pi",
      roleRuntimes: { caretaker: "claude" },
      runtimes: {},
    },
  });
  agentService = {
    db: openAgentServiceStore(),
    runtimes: { pi: fakeRuntime().runtime },
  };
});

afterAll(() => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  setSettings({ desk: null });
});

test("a role takes its own runtime from the settings, a role left out the agent service's default", async () => {
  // Claude not driven: the caretaker still starts, pi being able to run (`startBlockOf`).
  expect(
    await roleStartBlockOf(agentService, "caretaker", () => "")
  ).toBeUndefined();
  expect(
    await roleStartBlockOf(agentService, "main", () => "")
  ).toBeUndefined();
  agentService.runtimes.claude = fakeRuntime().runtime;
  roleAssignmentOf(agentService, "caretaker", "fix what went wrong", undefined);
  roleAssignmentOf(agentService, "main", "answer his words", undefined);
  expect(agentInRole(agentService.db, "caretaker")?.runtime).toBe("claude");
  expect(agentInRole(agentService.db, "main")?.runtime).toBe("pi");
});

// #2443: no Personal role and no project subject; an old change naming either is refused whole.
test("a change naming a role or a project is refused by its schema", () => {
  for (const extra of [{ role: "personal" }, { project: "test-shop" }]) {
    expect(AgentChange.safeParse({ action: "start", ...extra }).success).toBe(
      false
    );
  }
  expect(AgentChange.safeParse({ action: "start" }).success).toBe(true);
});

test("the main session and the caretaker stand from the agent service's start: an agent row with no assignment, so no turn; once each; none after one never began; a finished one stands again", () => {
  const { db } = agentService;
  seeding(db).run("delete from assignment");
  seeding(db).run("delete from agent");
  const stand = () => {
    standUp(agentService, "main", "answer his words");
    standUp(agentService, "caretaker", "fix what went wrong");
  };
  stand();
  stand();
  const rows = () =>
    db
      .query<{ id: string; role: string; status: string }, []>(
        "select id, role, status from agent order by created_at"
      )
      .all();
  expect(rows().map((r) => [r.role, r.status])).toEqual([
    ["main", "active"],
    ["caretaker", "active"],
  ]);
  expect(db.query("select count(*) as n from assignment").get()).toMatchObject({
    n: 0,
  });
  // A caretaker whose first turn never began: none again until a complaint (`roleStartBlockOf`); one that finished: again.
  const caretaker = agentInRole(db, "caretaker")?.id ?? "";
  seeding(db).run(
    "insert into assignment (id, agent_id, opened_at, opened_by, notes_path, why_not_started, closed_at) values ('asg_t', ?, ?, 'owner', '', 'never began', ?)",
    [caretaker, clock().toISOString(), clock().toISOString()]
  );
  seeding(db).run(
    "update agent set status = 'ended', ended_at = ? where id = ?",
    [clock().toISOString(), caretaker]
  );
  stand();
  expect(agentInRole(db, "caretaker")?.id).toBe(caretaker);
  seeding(db).run(
    "update assignment set why_not_started = null where id = 'asg_t'"
  );
  stand();
  expect(agentInRole(db, "caretaker")).toMatchObject({ status: "active" });
  expect(agentInRole(db, "caretaker")?.id).not.toBe(caretaker);
});

test("a standing role's session is titled by its role until he names it", () => {
  const a = agentInRole(agentService.db, "main");
  expect(a && sessionAgentFor(agentService.db, a).title).toBe(
    "Agent: Ask Life"
  );
  expect(
    a && sessionAgentFor(agentService.db, { ...a, name: "Mine" }).title
  ).toBe("Agent: Mine");
});

test("case desk-runtime-selector-isolation: the main session uses readMainBrief and low effort; runtimeFor looks up registered runtimes only", () => {
  const a = agentInRole(agentService.db, "main");
  const c = agentInRole(agentService.db, "caretaker");
  if (!(a && c)) {
    throw new Error("no standing agents");
  }
  expect(sessionAgentFor(agentService.db, a)).toMatchObject({
    effort: "low",
    isMainSession: true,
    rules: readMainBrief(),
  });
  expect(
    sessionAgentFor(agentService.db, { ...a, effort: "high" }).effort
  ).toBe("high");
  expect(sessionAgentFor(agentService.db, c).isMainSession).toBeUndefined();
  expect(runtimeFor(agentService, a.runtime)).toBe(
    agentService.runtimes[a.runtime]
  );
  expect(runtimeFor(agentService, "missing-runtime")).toBeUndefined();
});

test("a fresh install, no runtime or AI provider in its settings: every role and every worker runs on pi; with Codex as his AI, on Codex", () => {
  const { engine } = settings();
  setSettings({ desk: { runtimes: {} }, engine: null });
  const { db } = agentService;
  seeding(db).run("delete from assignment");
  seeding(db).run("delete from agent");
  standUp(agentService, "main", "answer his words");
  standUp(agentService, "caretaker", "fix what went wrong");
  expect(
    (["main", "caretaker"] as const).map((r) => agentInRole(db, r)?.runtime)
  ).toEqual(["pi", "pi"]);
  expect(runtimeOf({})).toBe("pi");
  // No runtime set: the agent service follows his AI provider when it is Claude or Codex (`runtimeOfEngine`).
  setSettings({ engine: "codex" });
  expect(runtimeOf({ role: "main" })).toBe("codex");
  setSettings({
    desk: {
      defaultRuntime: "pi",
      roleRuntimes: { caretaker: "claude" },
      runtimes: {},
    },
    engine: engine ?? null,
  });
});

test("a runtime that can't run: a start goes on pi; an agent with no session takes pi, once; one with a session stays", async () => {
  const claude = fakeRuntime();
  const pi = fakeRuntime();
  const d: AgentService = {
    db: agentService.db,
    runtimes: { claude: claude.runtime, pi: pi.runtime },
  };
  claude.blocked = "claude is not signed in";
  expect(await startBlockOf(d, { runtime: "claude" })).toBeUndefined();
  const { id: fresh } = insertAgent(d.db, {
    brief: "fix what went wrong",
    model: "opus",
    runtime: "claude",
  });
  const { id: kept } = insertAgent(d.db, {
    brief: "a project",
    runtime: "claude",
  });
  seeding(d.db).run("update agent set session = 'ses_kept' where id = ?", [
    kept,
  ]);
  const asked: string[] = [];
  const block = (r: string) => {
    asked.push(r);
    return d.runtimes[r]?.block() ?? Promise.resolve(undefined);
  };
  const a = agentOf(d.db, fresh);
  expect(a && (await applyRuntimeFallbackIfNeeded(d, a, block))).toMatchObject({
    model: null,
    runtime: "pi",
  });
  expect(agentOf(d.db, fresh)).toMatchObject({ model: null, runtime: "pi" });
  // Already on pi: nothing asked again.
  const after = agentOf(d.db, fresh);
  asked.length = 0;
  expect(after && (await applyRuntimeFallbackIfNeeded(d, after, block))).toBe(
    after
  );
  expect(asked).toEqual([]);
  // A session can't change runtime: it stays, blocked.
  const k = agentOf(d.db, kept);
  expect(k && (await applyRuntimeFallbackIfNeeded(d, k))).toBe(k);
  // pi can't run either: nothing gained, it stays, and a start says both.
  pi.blocked = "pi needs OPENROUTER_API_KEY";
  const { id: other } = insertAgent(d.db, {
    brief: "another",
    runtime: "claude",
  });
  const o = agentOf(d.db, other);
  expect(o && (await applyRuntimeFallbackIfNeeded(d, o))).toBe(o);
  // runtime-fallback-waits-for-move (#1314): his switch committed, its first turn not begun: never re-pointed mid-move.
  pi.blocked = undefined;
  const { id: moving } = insertAgent(d.db, {
    brief: "moved",
    runtime: "claude",
  });
  seeding(d.db).run(
    "insert into move (ask, agent_id, to_runtime, asked_at) values ('ask_move', ?, 'claude', '2026-12-06T10:00:00Z')",
    [moving]
  );
  seeding(d.db).run(
    "insert into agent_change (ask, applied_at) values ('ask_move', '2026-12-06T10:00:00Z')"
  );
  const m = agentOf(d.db, moving);
  expect(m && (await applyRuntimeFallbackIfNeeded(d, m, block))).toBe(m);
  pi.blocked = "pi needs OPENROUTER_API_KEY";
  expect(await startBlockOf(d, { runtime: "claude" })).toBe(
    "claude is not signed in; pi: pi needs OPENROUTER_API_KEY"
  );
});

test("an agent on pi by the fallback goes back home once its runtime runs, between turns, its pi session parked; his move elsewhere ends the fallback", async () => {
  const claude = fakeRuntime();
  const pi = fakeRuntime();
  const d: AgentService = {
    db: agentService.db,
    runtimes: { claude: claude.runtime, pi: pi.runtime },
  };
  claude.blocked = "claude is not signed in";
  const { id } = insertAgent(d.db, { brief: "a fallback", runtime: "claude" });
  const a = agentOf(d.db, id);
  await (a && applyRuntimeFallbackIfNeeded(d, a));
  expect(runtimeFallbackOf(d.db, id)).toBe("claude");
  // Its pi session, idle between turns.
  seeding(d.db).run("update agent set session = 'ses_pi' where id = ?", [id]);
  seeding(d.db).run(
    "insert into session (agent_id, runtime, ref, link, started_at) values (?, 'pi', 'ses_pi', '', ?)",
    [id, clock().toISOString()]
  );
  pi.sessions.set("ses_pi", { running: false });
  // Unchecked or still blocked: it stays on pi.
  seeding(d.db).run("delete from runtime_block");
  await returnFromFallbacks(d);
  await writeRuntimeBlocks(d);
  await returnFromFallbacks(d);
  expect(agentOf(d.db, id)).toMatchObject({ runtime: "pi", session: "ses_pi" });
  // Claude runs again: home, a fresh session at its next wake, the pi one parked.
  claude.blocked = undefined;
  await writeRuntimeBlocks(d);
  await returnFromFallbacks(d);
  expect(agentOf(d.db, id)).toMatchObject({ runtime: "claude", session: null });
  expect(runtimeFallbackOf(d.db, id)).toBeNull();
  expect(parkedSessionOf(d.db, id, "pi")?.ref).toBe("ses_pi");
  // Its warm pi process is closed, not left idling (life#2681).
  expect(pi.stopped).toEqual(["ses_pi"]);
});

// fallback-keeps-model (round 4, gap 1): pi can't run his chosen model, so the fallback clears it; the trip home
// restores the model and effort he chose, none of a parked session being reused.
test("fallback-keeps-model: an agent on his chosen model falls back to pi and comes home on that model and effort", async () => {
  const claude = fakeRuntime();
  const pi = fakeRuntime();
  const d: AgentService = {
    db: agentService.db,
    runtimes: { claude: claude.runtime, pi: pi.runtime },
  };
  claude.blocked = "claude is not signed in";
  const { id } = insertAgent(d.db, { brief: "his model", runtime: "claude" });
  seeding(d.db).run(
    "update agent set model = 'opus', effort = 'high' where id = ?",
    [id]
  );
  const a = agentOf(d.db, id);
  expect(await (a && applyRuntimeFallbackIfNeeded(d, a))).toMatchObject({
    effort: null,
    model: null,
    runtime: "pi",
  });
  expect(agentOf(d.db, id)).toMatchObject({ effort: null, model: null });
  claude.blocked = undefined;
  await writeRuntimeBlocks(d);
  await returnFromFallbacks(d);
  expect(agentOf(d.db, id)).toMatchObject({
    effort: "high",
    model: "opus",
    runtime: "claude",
  });
});

// fallback-return-carries-delta (life#2114): the trip home told what pi did, as a move's handover; only its first turn.
test("fallback-return-carries-delta: the first turn back home is told pi's session's delta, files and commands included; later turns are not", async () => {
  const claude = fakeRuntime();
  const pi = fakeRuntime();
  const d: AgentService = {
    db: agentService.db,
    runtimes: { claude: claude.runtime, pi: pi.runtime },
  };
  claude.blocked = "claude is not signed in";
  const { id } = insertAgent(d.db, { brief: "a trip home", runtime: "claude" });
  openAssignment(d, id, { openedBy: "owner" });
  const a = agentOf(d.db, id);
  await (a && applyRuntimeFallbackIfNeeded(d, a));
  seeding(d.db).run("update agent set session = 'ses_trip' where id = ?", [id]);
  seeding(d.db).run(
    "insert into session (agent_id, runtime, ref, link, started_at) values (?, 'pi', 'ses_trip', '', ?)",
    [id, clock().toISOString()]
  );
  pi.sessions.set("ses_trip", { running: false });
  pi.exchanges.set("ses_trip", [
    {
      at: clock().toISOString(),
      files: ["plan.md"],
      kind: "did",
      text: 'write {"path":"plan.md"}',
    },
  ]);
  claude.blocked = undefined;
  await writeRuntimeBlocks(d);
  await returnFromFallbacks(d);
  const home = agentOf(d.db, id);
  const s = currentAssignmentOf(d.db, id);
  if (!(home && s)) {
    throw new Error("no agent or assignment");
  }
  const told = (await movedLinesOf(d, null, s, home)).join("\n");
  expect(told).toContain("you are back on it from pi");
  expect(told).toContain("read `git status` and `git diff` first");
  // pi's sessions have no link: none said.
  expect(told).toContain("where you stood.");
  expect(told).toContain("Files it changed:\n- plan.md");
  // return-delta-after-long-wait (#2167): a first turn back two days on, after a long wait, is still told.
  setSystemTime(new Date(clock().getTime() + 2 * 24 * 60 * 60 * 1000));
  try {
    expect((await movedLinesOf(d, null, s, home)).join("\n")).toContain(
      "Files it changed:\n- plan.md"
    );
  } finally {
    setSystemTime();
  }
  // fallback-twice-wording (round 5, gap 5): a second fallback's first pi turn gets the delta, never "back on it from pi".
  const again = (
    await movedLinesOf(d, null, s, { ...home, runtime: "pi", session: null })
  ).join("\n");
  expect(again).not.toContain("back on it");
  expect(again).toContain("Files it changed:\n- plan.md");
  // Its first session home started: nothing more told.
  seeding(d.db).run(
    "insert into session (agent_id, runtime, ref, link, started_at) values (?, 'claude', 'ses_home', '', ?)",
    [id, new Date(clock().getTime() + 1000).toISOString()]
  );
  expect(await movedLinesOf(d, null, s, { ...home, session: null })).toEqual(
    []
  );
});

// old-move-not-fallback (life#2187): only the trip home parks `'fallback'`; his move's switch parks `'runtime'`, and the
// agent's first turn on its new runtime is never told it is back from a fallback, however old that move.
test("old-move-not-fallback: a switch at his word is never told as a trip home; the trip home parks 'fallback'", async () => {
  const claude = fakeRuntime();
  const pi = fakeRuntime();
  const d: AgentService = {
    db: agentService.db,
    runtimes: { claude: claude.runtime, pi: pi.runtime },
  };
  const { id } = insertAgent(d.db, { brief: "a moved one", runtime: "claude" });
  openAssignment(d, id, { openedBy: "owner" });
  seeding(d.db).run("update agent set session = 'ses_claude' where id = ?", [
    id,
  ]);
  seeding(d.db).run(
    "insert into session (agent_id, runtime, ref, link, started_at) values (?, 'claude', 'ses_claude', '', ?)",
    [id, clock().toISOString()]
  );
  d.db.transaction(() => switchAgentRuntime(d.db, id, "pi", null))();
  const moved = agentOf(d.db, id);
  const s = currentAssignmentOf(d.db, id);
  if (!(moved && s)) {
    throw new Error("no agent or assignment");
  }
  expect(await movedLinesOf(d, null, s, moved)).toEqual([]);
  // The trip home parks its pi session `'fallback'`, still reusable by a switch back.
  seeding(d.db).run(
    "insert or replace into runtime_fallback (agent_id, from_runtime, at) values (?, 'claude', ?)",
    [id, clock().toISOString()]
  );
  seeding(d.db).run("update agent set session = 'ses_pi' where id = ?", [id]);
  seeding(d.db).run(
    "insert into session (agent_id, runtime, ref, link, started_at) values (?, 'pi', 'ses_pi', '', ?)",
    [id, new Date(clock().getTime() + 1000).toISOString()]
  );
  pi.sessions.set("ses_pi", { running: false });
  await writeRuntimeBlocks(d);
  await returnFromFallbacks(d);
  expect(
    d.db
      .query<{ why_ended: string }, [string]>(
        "select why_ended from session where ref = ?"
      )
      .get("ses_pi")?.why_ended
  ).toBe("fallback");
  expect(parkedSessionOf(d.db, id, "pi")?.ref).toBe("ses_pi");
  const home = agentOf(d.db, id);
  expect((await movedLinesOf(d, null, s, home ?? moved)).join("\n")).toContain(
    "you are back on it from pi"
  );
});

// The loop guard (`workerStartBlockOf`): a worker whose first turn never began is not registered again until a newer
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
    "insert into assignment (id, agent_id, opened_at, opened_by, notes_path, why_not_started, closed_at) values ('asg_loop', ?, ?, 'owner', '', 'never began', ?)",
    [id, endedAt, endedAt]
  );
  seeding(db).run(
    "update agent set status = 'ended', ended_at = ? where id = ?",
    [endedAt, id]
  );
  expect(await workerStartBlockOf(agentService, () => endedAt)).toBe(
    "the worker did not start (never began); what comes next tries again"
  );
  expect(
    await workerStartBlockOf(agentService, () => "2026-12-06T09:00:00.000Z")
  ).toContain("did not start");
  expect(
    await workerStartBlockOf(agentService, () => "2026-12-06T10:00:01.000Z")
  ).toBeUndefined();
});

describe("codex parity", () => {
  it("codex-block-stays-visible: even a new agent never switches to pi", async () => {
    const codex = fakeRuntime();
    codex.blocked = "codex is signed out";
    const d: AgentService = {
      db: agentService.db,
      runtimes: { codex: codex.runtime, pi: fakeRuntime().runtime },
    };
    expect(await startBlockOf(d, { runtime: "codex" })).toBe(codex.blocked);
    const { id } = insertAgent(d.db, { brief: "a task", runtime: "codex" });
    const fresh = agentOf(d.db, id);
    expect(
      fresh && (await applyRuntimeFallbackIfNeeded(d, fresh))
    ).toMatchObject({
      runtime: "codex",
    });
    expect(agentOf(d.db, id)?.runtime).toBe("codex");
  });
});
