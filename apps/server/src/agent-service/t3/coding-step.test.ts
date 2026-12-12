import { afterEach, expect, test as it, setSystemTime, spyOn } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock, DAY, MIN } from "../../core/clock";
import { gitOut } from "../../core/git";
import { AGENT_SERVICE_WORKTREES, LIFE_STATE_DIR } from "../../core/paths";
import { MATTER_HANDED_BACK } from "../../events/events";
import { recordMatterControl } from "../../memory/matters/matter-controls";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { register, setWait } from "../assignments/assignment-writes";
// biome-ignore lint/performance/noNamespaceImport: test spies on readMatterCodingRepo
import * as codingWorktree from "../assignments/coding-worktree";
import { codingFolderOf } from "../assignments/coding-worktree";
import { continueOnMac } from "../moves/continue-on-mac";
import type { Agent } from "../runtimes/contract";
import {
  advance,
  ahead,
  asgOf,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { pollHandBacks } from "../wakes/hand-back";
import { wakeDue } from "../wakes/wake-due";

// A matter's coding step (plan step 6, #2065): an agent on any runtime works in its own worktree of his repo, never his checkout;
// he takes the matter, edits there, hands it back, and the agent wakes at once in the same worktree, on his state.

const MATTER = "matter_00000000c601";
const matter = (): MatterSeed => ({
  at: clock().toISOString(),
  goal: "The export button works",
  id: MATTER,
  matterKey: MATTER,
  primary: { at: clock().toISOString(), ref: "msg:gmail|c601" },
  title: "Export button",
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
  rmSync(MATTER_LOG, { force: true });
  rmSync(AGENT_SERVICE_WORKTREES, { force: true, recursive: true });
  setSystemTime();
});

it("an agent on one of his repos works in its own worktree on any runtime, made once, never his checkout; any other stays in its folder", () => {
  const repo = madeUpRepo();
  const root = mkdtempSync(join(tmpdir(), "life-worktrees-"));
  const a = { folder: repo, id: "agt_c1", role: null };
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
  // No runtime is asked: moved off pi it keeps its worktree (#2111). A standing role, Life's own folders and a folder
  // outside git: their folder.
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

it("take, edit in the worktree, hand back: the coding agent wakes at once in the same worktree, on his state", async () => {
  const { agentService, end, fake } = setup();
  // The made-up runtime stands as pi, telling where each session runs.
  const folders: string[] = [];
  const seen = (agent: Agent) => folders.push(agent.folder);
  agentService.runtimes.pi = {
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
  const id = register(agentService, {
    brief: "Test brief: fix the export button",
    folder: repo,
    runtime: "pi",
  });
  seeding(agentService.db).run(
    "update assignment set matter_id = ? where id = ?",
    [MATTER, asgOf(agentService, id)]
  );
  seedMatterEvents([matter()]);
  await wakeDue(agentService);
  const tree = join(AGENT_SERVICE_WORKTREES, id);
  expect(folders).toEqual([tree]);
  await setWait(agentService, on(agentService, id), {
    events: [],
    reason: "his review",
    until: ahead(DAY),
  });
  await end(id);
  pollHandBacks(agentService);

  recordMatterControl(MATTER, { kind: "take" });
  pollHandBacks(agentService);
  writeFileSync(join(tree, "fix.ts"), "his fix\n");
  recordMatterControl(MATTER, { kind: "hand_back" });
  pollHandBacks(agentService);
  pollHandBacks(agentService);
  const queued = agentService.db
    .query<{ name: string; payload: string }, []>(
      "select name, payload from event"
    )
    .all();
  expect(queued).toHaveLength(1);
  expect(queued[0]?.name).toBe(MATTER_HANDED_BACK);
  expect(JSON.parse(queued[0]?.payload ?? "{}").matter).toBe(MATTER);

  await wakeDue(agentService);
  expect(folders).toEqual([tree, tree]);
  expect(fake.said.at(-1)?.message).toContain(MATTER_HANDED_BACK);
  expect(existsSync(join(tree, "fix.ts"))).toBe(true);
  expect(existsSync(join(repo, "fix.ts"))).toBe(false);
});

it("a session its own file places in another folder (his checkout, before the worktree) is never resumed: the wake starts fresh in the worktree", async () => {
  const { agentService, end, fake } = setup();
  const repo = madeUpRepo();
  const starts: string[] = [];
  let ranIn: string | undefined;
  agentService.runtimes.fake = {
    ...fake.runtime,
    readSessionFolder: () => ranIn,
    start: (agent, brief) => {
      starts.push(agent.folder);
      return fake.runtime.start(agent, brief);
    },
  };
  const id = register(agentService, {
    brief: "Test brief: fix the export button",
    folder: repo,
    runtime: "fake",
  });
  await wakeDue(agentService);
  const tree = join(AGENT_SERVICE_WORKTREES, id);
  expect(starts).toEqual([tree]);
  const wakeAgain = async () => {
    await setWait(agentService, on(agentService, id), {
      events: [],
      reason: "a check",
      until: ahead(MIN * 10),
    });
    await end(id);
    advance(MIN * 11);
    await wakeDue(agentService);
  };
  // Its file says the worktree: resumed there.
  ranIn = tree;
  await wakeAgain();
  expect(starts).toEqual([tree]);
  // Its file says his checkout: a fresh session in the worktree, the old one ended.
  ranIn = repo;
  await wakeAgain();
  expect(starts).toEqual([tree, tree]);
});

it("case desk-session-agent-folder-preserved: wakeDue uses the matter coding worktree while reminder and continueOnMac keep codingFolderOf(a)", async () => {
  const { agentService, end, fake } = setup();
  const repo = madeUpRepo();
  const agentDir = mkdtempSync(join(tmpdir(), "life-agent-home-"));
  const repoSpy = spyOn(
    codingWorktree,
    "readMatterCodingRepo"
  ).mockResolvedValue(repo);
  const folders = {
    continueOnMac: [] as string[],
    remind: [] as string[],
    start: [] as string[],
  };
  agentService.runtimes.fake = {
    ...fake.runtime,
    continueOnMac: (agent) => {
      folders.continueOnMac.push(agent.folder);
      return Promise.resolve();
    },
    send: (agent, ref, message) => {
      folders.remind.push(agent.folder);
      return fake.runtime.send(agent, ref, message);
    },
    start: (agent, brief) => {
      folders.start.push(agent.folder);
      return fake.runtime.start(agent, brief);
    },
  };
  try {
    seedMatterEvents([matter()]);
    const id = register(agentService, {
      brief: "Test brief: fix the export button",
      folder: agentDir,
      matter: MATTER,
      runtime: "fake",
    });

    // Wake uses the per-matter coding worktree.
    await wakeDue(agentService);
    const matterTree = join(AGENT_SERVICE_WORKTREES, MATTER);
    expect(folders.start).toEqual([matterTree]);

    // End the turn without calling a registered agent tool: reminder keeps `codingFolderOf(a)` (agentDir) and never recreates a deleted matter worktree.
    rmSync(matterTree, { force: true, recursive: true });
    await end(id);
    expect(folders.remind).toEqual([agentDir]);
    expect(existsSync(matterTree)).toBe(false);

    // Finish the reminded turn, then continueOnMac: keeps `codingFolderOf(a)` (agentDir) and creates no matter worktree.
    await setWait(agentService, on(agentService, id), {
      events: [],
      reason: "waiting",
      until: ahead(DAY),
    });
    await end(id);
    const res = await continueOnMac(agentService, id);
    expect(res).toEqual({ id });
    expect(folders.continueOnMac).toEqual([agentDir]);
    expect(existsSync(matterTree)).toBe(false);
  } finally {
    repoSpy.mockRestore();
    rmSync(agentDir, { force: true, recursive: true });
    rmSync(repo, { force: true, recursive: true });
  }
});
