import { afterEach, expect, setSystemTime, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock, DAY } from "../core/clock";
import { DESK_WORKTREES, LIFE_STATE_DIR } from "../core/paths";
import { gitOut } from "../core/proc";
import { MATTER_HANDED_BACK } from "../host/events";
import { recordAttentionControl } from "../memory/attention-controls";
import { appendAttentionMatter } from "../memory/attention-store";
import { ATTENTION_MATTERS } from "../memory/memory-files";
import type { AttentionMatter } from "../records/attention";
import { register, setWait } from "./agent-actions";
import { codingFolderOf } from "./coding-worktree";
import { wakeDue } from "./desk-clock";
import { pollHandBacks } from "./hand-back";
import type { Agent } from "./runtimes/contract";
import { ahead, asgOf, on, setup } from "./test-desk";

// A matter's coding step (plan step 6, #2065): a pi agent works in its own worktree of his repo, never his checkout;
// he takes the matter, edits there, hands it back, and the agent wakes at once in the same worktree, on his state.

const MATTER = "matter_00000000c601";
const matter = (): AttentionMatter => ({
  areas: [],
  at: clock().toISOString(),
  deadline: null,
  delivery: "offer",
  evidence: "strong",
  feedback: null,
  goal: "The export button works",
  id: MATTER,
  impact: "medium",
  materialChange: "none",
  matterKey: MATTER,
  nextCheck: null,
  notifiedAt: null,
  notifiedDeadline: null,
  notifiedVersions: null,
  people: [],
  policyHash: "0123456789abcdef",
  projects: [],
  rev: 1,
  schemaVersion: 1,
  snoozedUntil: null,
  sources: [{ at: clock().toISOString(), sourceRef: "msg:gmail|c601" }],
  state: "open",
  steps: [],
  title: "Export button",
  unknowns: [],
});

/** A made-up repo of his with one commit, outside Life's folders. */
function madeUpRepo() {
  const repo = mkdtempSync(join(tmpdir(), "life-coding-repo-"));
  gitOut(repo, ["init", "-q", "-b", "main"]);
  writeFileSync(join(repo, "app.ts"), "export const x = 1;\n");
  gitOut(repo, ["add", "."]);
  gitOut(repo, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-q",
    "-m",
    "first",
  ]);
  return repo;
}

afterEach(() => {
  rmSync(ATTENTION_MATTERS, { force: true });
  rmSync(DESK_WORKTREES, { force: true, recursive: true });
  setSystemTime();
});

test("a pi agent on one of his repos works in its own worktree, made once, never his checkout; any other stays in its folder", () => {
  const repo = madeUpRepo();
  const root = mkdtempSync(join(tmpdir(), "life-worktrees-"));
  const a = { folder: repo, id: "agt_c1", role: null, runtime: "pi" };
  const tree = codingFolderOf(a, root);
  expect(tree).toBe(join(root, "agt_c1"));
  expect(gitOut(tree, ["branch", "--show-current"])).toBe("life/agt_c1");
  expect(gitOut(repo, ["branch", "--show-current"])).toBe("main");
  // His edit there never touches his checkout.
  writeFileSync(join(tree, "fix.ts"), "fixed\n");
  expect(existsSync(join(repo, "fix.ts"))).toBe(false);
  expect(codingFolderOf(a, root)).toBe(tree);
  // A worktree folder deleted by hand comes back on its branch, its commits kept.
  gitOut(tree, ["add", "."]);
  gitOut(tree, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-q",
    "-m",
    "fix",
  ]);
  rmSync(tree, { force: true, recursive: true });
  expect(codingFolderOf(a, root)).toBe(tree);
  expect(existsSync(join(tree, "fix.ts"))).toBe(true);
  // Claude and Codex, a standing role, Life's own folders and a folder outside git: their folder.
  expect(codingFolderOf({ ...a, runtime: "claude" }, root)).toBe(repo);
  expect(codingFolderOf({ ...a, role: "main" }, root)).toBe(repo);
  const own = join(LIFE_STATE_DIR, "projects", "c1");
  mkdirSync(own, { recursive: true });
  expect(codingFolderOf({ ...a, folder: own, id: "agt_c2" }, root)).toBe(own);
  // A worktree that can't be made (a repo with no commit yet) throws: the session never starts in his checkout.
  const empty = mkdtempSync(join(tmpdir(), "life-empty-repo-"));
  gitOut(empty, ["init", "-q"]);
  expect(() =>
    codingFolderOf({ ...a, folder: empty, id: "agt_c4" }, root)
  ).toThrow("git worktree");
  const plain = mkdtempSync(join(tmpdir(), "life-plain-"));
  expect(codingFolderOf({ ...a, folder: plain, id: "agt_c3" }, root)).toBe(
    plain
  );
});

test("take, edit in the worktree, hand back: the coding agent wakes at once in the same worktree, on his state", async () => {
  const { desk, end, fake } = setup();
  // The made-up runtime stands as pi, telling where each session runs.
  const folders: string[] = [];
  const seen = (agent: Agent) => folders.push(agent.folder);
  desk.runtimes.pi = {
    ...fake.runtime,
    send: (agent, ref, message) => {
      seen(agent);
      return fake.runtime.send(agent, ref, message);
    },
    start: (agent, brief) => {
      seen(agent);
      return fake.runtime.start(agent, brief);
    },
  };
  const repo = madeUpRepo();
  const id = register(desk, {
    brief: "Test brief: fix the export button",
    folder: repo,
    runtime: "pi",
  });
  desk.db.run("update assignment set matter_id = ? where id = ?", [
    MATTER,
    asgOf(desk, id),
  ]);
  appendAttentionMatter(matter());
  await wakeDue(desk);
  const tree = join(DESK_WORKTREES, id);
  expect(folders).toEqual([tree]);
  await setWait(desk, on(desk, id), {
    events: [],
    reason: "his review",
    until: ahead(DAY),
  });
  await end(id);
  pollHandBacks(desk);

  recordAttentionControl(MATTER, { kind: "take" });
  pollHandBacks(desk);
  writeFileSync(join(tree, "fix.ts"), "his fix\n");
  recordAttentionControl(MATTER, { kind: "hand_back" });
  pollHandBacks(desk);
  pollHandBacks(desk);
  const queued = desk.db
    .query<{ name: string; payload: string }, []>(
      "select name, payload from event"
    )
    .all();
  expect(queued).toHaveLength(1);
  expect(queued[0]?.name).toBe(MATTER_HANDED_BACK);
  expect(JSON.parse(queued[0]?.payload ?? "{}").matter).toBe(MATTER);

  await wakeDue(desk);
  expect(folders).toEqual([tree, tree]);
  expect(fake.said.at(-1)?.message).toContain(MATTER_HANDED_BACK);
  expect(existsSync(join(tree, "fix.ts"))).toBe(true);
  expect(existsSync(join(repo, "fix.ts"))).toBe(false);
});
