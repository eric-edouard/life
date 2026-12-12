import { afterEach, expect, test as it, setSystemTime } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { leasedAssignmentOf } from "../../agent-service-reads/matter-wake-reads";
import {
  holderOfMatter,
  matterWorkOf,
} from "../../agent-service-reads/move-read";
import { clock, HOUR, iso } from "../../core/clock";
import { gitOut } from "../../core/git";
import {
  claimAgentTurn,
  rollbackUnstartedTurn,
} from "../agent-turns/run-agent-turn";
import { closeTurnInTx } from "../agent-turns/settle-agent-turn";
import type { AgentService } from "../store/agent-service-writes";
import {
  closeOpenAssignment,
  moveAssignment,
  openAgentServiceStore,
  parkAgentMatterWork,
  recordSession,
  unparkAgentMatterWork,
} from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { openAssignment, register } from "./assignment-writes";
import { codingFolderOf } from "./coding-worktree";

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

// Regression (c1-matter-work-lease, #2443): live turn/stop/move/close operations keep matter_work accurate without
// step-anchor indirection.
it("c1-matter-work-lease: turn claim, rollback, settle, park/unpark, move, and close keep matter_work in sync", () => {
  setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
  const dir = tempDir("life-mw-live-");
  const db = openAgentServiceStore(join(dir, "desk.sqlite"));
  const agentService: AgentService = {
    db,
    runtimes: { fake: fakeRuntime().runtime },
  };
  const a1 = register(agentService, {
    brief: "Worker 1",
    folder: dir,
    runtime: "fake",
  });
  const a2 = register(agentService, {
    brief: "Worker 2",
    folder: dir,
    runtime: "fake",
  });

  const asgId = openAssignment(agentService, a1, {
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
  recordSession(agentService, row1, turn, {
    link: "fake://sess-1",
    ref: "sess-1",
  });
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
  expect(leasedAssignmentOf(db, "matter_live")).toBeUndefined();
  unparkAgentMatterWork(db, a1);
  expect(matterWorkOf(db, "matter_live")?.lease).toBe("idle");

  // Moving the assignment rebinds matter_work to the new agent.
  moveAssignment(db, asgId, a2, []);
  expect(matterWorkOf(db, "matter_live")?.agent_id).toBe(a2);
  expect(holderOfMatter(db, "matter_live")).toBe(a2);

  // Closing the assignment releases matter_work.
  closeOpenAssignment(db, asgId, { outcome: "done" });
  expect(matterWorkOf(db, "matter_live")).toBeNull();
  expect(leasedAssignmentOf(db, "matter_live")).toBeUndefined();
  db.close();
});

it("codingFolderOf creates a per-matter git worktree for a coding step when repoPath is supplied", () => {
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
