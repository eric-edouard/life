import { afterEach, expect, setSystemTime, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock, HOUR, iso } from "../../core/clock";
import { gitOut } from "../../core/proc";
import { openWritable } from "../../core/sqlite";
import { agentOf, openTurn } from "../../desk-store/desk-read";
import {
  hasLiveMatterLease,
  holderOfMatter,
  liveMatterWorks,
  matterWorkOf,
} from "../../desk-store/move-read";
import {
  claimAgentTurn,
  rollbackUnstartedTurn,
} from "../agent-turns/run-agent-turn";
import { closeTurnInTx } from "../agent-turns/settle-agent-turn";
import { openAssignment, register } from "../door/agent-actions";
import { codingFolderOf } from "../t3/coding-worktree";
import { fakeRuntime } from "../test-support/fake-runtime";
import {
  closeAssignmentRow,
  type Desk,
  moveAssignment,
  openDesk,
  parkAgentMatterWork,
  recordSession,
  unparkAgentMatterWork,
} from "./desk-store";
import { stepMatterWork } from "./store-step";

const dirs: string[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  setSystemTime();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

// Regression (c1-matter-work-lease, #2443): store step creates matter_work behind a dated backup, backfills active
// running/idle/parked matter leases cleanly, is idempotent, and live turn/stop/move/close operations keep matter_work
// accurate without step-anchor indirection.
test("c1-matter-work-lease: stepMatterWork creates matter_work behind a backup and backfills running, idle, and parked leases idempotently", () => {
  const dir = tempDir("life-mw-step-");
  const path = join(dir, "desk.sqlite");
  const db = openDesk(path);
  const t0 = "2026-12-06T10:00:00.000Z";
  const t1 = "2026-12-06T10:15:00.000Z";
  const desk: Desk = { db, runtimes: { fake: fakeRuntime().runtime } };
  const activeAgent = register(desk, {
    brief: "Active worker",
    folder: dir,
    runtime: "fake",
  });
  const stoppedAgent = register(desk, {
    brief: "Stopped worker",
    folder: dir,
    runtime: "fake",
  });
  db.run("update agent set status = 'stopped' where id = ?", [stoppedAgent]);

  // Simulate a pre-C1 desk store that has assignments with matter_id but no matter_work table yet.
  db.run("drop table matter_work");
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until, notes_path, matter_id) values ('asg_run', ?, ?, 'desk', ?, 'a.md', 'matter_run')",
    [activeAgent, t0, t0]
  );
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until, notes_path, matter_id) values ('asg_idle', ?, ?, 'desk', ?, 'b.md', 'matter_idle')",
    [activeAgent, t0, t0]
  );
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until, notes_path, matter_id) values ('asg_park', ?, ?, 'desk', ?, 'c.md', 'matter_park')",
    [stoppedAgent, t0, t0]
  );
  // Open turn on asg_run -> lease 'running'; ended turn on asg_idle -> lease 'idle' with last_result/last_turn_at.
  db.run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at) values (?, 'asg_run', 'sess-run', 'first', ?)",
    [activeAgent, t1]
  );
  db.run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at, ended_at, outcome) values (?, 'asg_idle', 'sess-idle', 'first', ?, ?, 'waited')",
    [activeAgent, t0, t1]
  );
  db.close();

  expect(stepMatterWork(path, dir)).toBe("migrated");
  expect(
    readdirSync(dir).some((f) => f.startsWith("desk-before-matter-work-"))
  ).toBe(true);
  // Idempotent on second run.
  expect(stepMatterWork(path, dir)).toBe("in shape");

  const check = openWritable(path, 5000);
  try {
    expect(matterWorkOf(check, "matter_run")).toEqual({
      agent_id: activeAgent,
      last_result: null,
      last_turn_at: null,
      lease: "running",
      matter_id: "matter_run",
      session: "sess-run",
    });
    expect(matterWorkOf(check, "matter_idle")).toEqual({
      agent_id: activeAgent,
      last_result: "waited",
      last_turn_at: t1,
      lease: "idle",
      matter_id: "matter_idle",
      session: "sess-idle",
    });
    expect(matterWorkOf(check, "matter_park")).toEqual({
      agent_id: stoppedAgent,
      last_result: null,
      last_turn_at: null,
      lease: "parked",
      matter_id: "matter_park",
      session: null,
    });
    expect(hasLiveMatterLease(check, "matter_run")).toBe(true);
    expect(hasLiveMatterLease(check, "matter_idle")).toBe(true);
    expect(hasLiveMatterLease(check, "matter_park")).toBe(false);
    expect(holderOfMatter(check, "matter_run")).toBe(activeAgent);
    expect(holderOfMatter(check, "matter_park")).toBeNull();
    expect(
      liveMatterWorks(check)
        .map((w) => w.matter_id)
        .sort()
    ).toEqual(["matter_idle", "matter_run"]);
  } finally {
    check.close();
  }
});

test("c1-matter-work-lease: turn claim, rollback, settle, park/unpark, move, and close keep matter_work in sync", () => {
  setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
  const dir = tempDir("life-mw-live-");
  const db = openDesk(join(dir, "desk.sqlite"));
  const desk: Desk = { db, runtimes: { fake: fakeRuntime().runtime } };
  const a1 = register(desk, {
    brief: "Worker 1",
    folder: dir,
    runtime: "fake",
  });
  const a2 = register(desk, {
    brief: "Worker 2",
    folder: dir,
    runtime: "fake",
  });

  const asgId = openAssignment(desk, a1, {
    matter: "matter_live",
    openedBy: "desk",
  });
  expect(matterWorkOf(db, "matter_live")).toMatchObject({
    agent_id: a1,
    lease: "idle",
    matter_id: "matter_live",
  });

  // Claiming a turn marks lease = 'running'; rollback restores 'idle'.
  const row1 = agentOf(db, a1);
  if (!row1) {
    throw new Error("missing agent");
  }
  const claimed = claimAgentTurn(db, {
    agent: row1,
    assignmentId: asgId,
    cause: "first",
  });
  if (claimed === null) {
    throw new Error("expected claimed turn");
  }
  expect(matterWorkOf(db, "matter_live")?.lease).toBe("running");
  rollbackUnstartedTurn(db, claimed);
  expect(matterWorkOf(db, "matter_live")?.lease).toBe("idle");

  // Claiming and settling records session, last_result, last_turn_at, and restores 'idle'.
  const turn = claimAgentTurn(db, {
    agent: row1,
    assignmentId: asgId,
    cause: "first",
  });
  if (turn === null) {
    throw new Error("expected turn");
  }
  recordSession(desk, row1, turn, { link: "fake://sess-1", ref: "sess-1" });
  expect(matterWorkOf(db, "matter_live")?.session).toBe("sess-1");
  setSystemTime(new Date(clock().getTime() + HOUR));
  const settledAt = iso(clock().getTime());
  const open = openTurn(db, a1);
  if (!open) {
    throw new Error("expected open turn");
  }
  db.transaction(() => closeTurnInTx(db, open, "waited", undefined))();
  expect(matterWorkOf(db, "matter_live")).toEqual({
    agent_id: a1,
    last_result: "waited",
    last_turn_at: settledAt,
    lease: "idle",
    matter_id: "matter_live",
    session: "sess-1",
  });

  // Stop / resume parks and unparks matter_work.
  parkAgentMatterWork(db, a1);
  expect(matterWorkOf(db, "matter_live")?.lease).toBe("parked");
  expect(hasLiveMatterLease(db, "matter_live")).toBe(false);
  unparkAgentMatterWork(db, a1);
  expect(matterWorkOf(db, "matter_live")?.lease).toBe("idle");

  // Moving the assignment rebinds matter_work to the new agent.
  moveAssignment(db, asgId, a2, []);
  expect(matterWorkOf(db, "matter_live")?.agent_id).toBe(a2);
  expect(holderOfMatter(db, "matter_live")).toBe(a2);

  // Closing the assignment releases matter_work.
  closeAssignmentRow(db, asgId, { outcome: "done" });
  expect(matterWorkOf(db, "matter_live")).toBeNull();
  expect(hasLiveMatterLease(db, "matter_live")).toBe(false);
  db.close();
});

test("codingFolderOf creates a per-matter git worktree for a coding step when repoPath is supplied", () => {
  const dir = tempDir("life-mw-wt-");
  const repo = join(dir, "repo");
  const root = join(dir, "worktrees");
  const agentDir = join(dir, "agent-home");
  mkdirSync(repo, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  gitOut(repo, ["init", "-q"]);
  gitOut(repo, ["config", "user.email", "test@example.test"]);
  gitOut(repo, ["config", "user.name", "Test"]);
  writeFileSync(join(repo, "README.md"), "test\n");
  gitOut(repo, ["add", "README.md"]);
  gitOut(repo, ["commit", "-q", "-m", "init"]);

  const tree = codingFolderOf(
    { folder: agentDir, id: "agt_000000000001", role: null },
    root,
    { matterId: "matter_code_1", repoPath: repo }
  );
  expect(tree).toBe(join(root, "matter_code_1"));
  expect(existsSync(join(tree, "README.md"))).toBe(true);
  // Second call reuses the existing worktree idempotently.
  expect(
    codingFolderOf(
      { folder: agentDir, id: "agt_000000000001", role: null },
      root,
      { matterId: "matter_code_1", repoPath: repo }
    )
  ).toBe(tree);
});
