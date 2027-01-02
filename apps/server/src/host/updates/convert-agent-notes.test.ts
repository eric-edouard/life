import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { dataGitOut } from "../../core/git";
import { takeOwned, releasePath } from "../../core/lock";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { stage } from "../backups/export";
import { restore } from "../backups/restore";
import { convertAgentNotes, notesReceipt } from "./convert-agent-notes";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "notes-history-"));
  roots.push(root);
  return {
    dataDir: join(root, "data"),
    lock: join(root, "service.lock"),
    notes: join(root, "notes"),
    now: () => Date.UTC(2027, 0, 2),
    stateDir: root,
  };
}
const git = (dir: string, ...args: string[]) => dataGitOut(dir, args);
function repo(dir: string) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.test");
}
function save(dir: string, subject: string) {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", subject);
  return git(dir, "rev-parse", "HEAD");
}
function example(dir: string) {
  repo(dir);
  mkdirSync(join(dir, "garden"));
  writeFileSync(join(dir, "garden", "old.md"), "draft");
  const id = save(dir, "Plan the garden");
  rmSync(join(dir, "garden", "old.md"));
  writeFileSync(join(dir, "garden", "note.md"), "before");
  save(dir, "agent service: worker's turn on assignment");
  return id;
}
const page = (dir: string) =>
  join(dir, "garden", "log", "history-before-2027-01.md");
const read = (path: string) => readFileSync(path, "utf8");
const backups = (state: string) => join(state, "migrations-backup");

test("plain install, missing and ordinary notes folders have no migration backup", async () => {
  for (const kind of ["unset", "missing", "ordinary"]) {
    const o = fixture();
    if (kind === "ordinary") mkdirSync(o.notes);
    await convertAgentNotes({
      ...o,
      notes: kind === "unset" ? undefined : o.notes,
    });
    expect(existsSync(backups(o.stateDir))).toBe(false);
    expect(existsSync(o.notes)).toBe(kind === "ordinary");
  }
});

test("notes history covers all branches once, counts turns, retains staged and working bytes and restores the bundle", async () => {
  const o = fixture();
  const dir = o.notes;
  const id = example(dir);
  git(dir, "branch", "old", id);
  git(dir, "commit", "--allow-empty", "-qm", "Empty checkpoint");
  writeFileSync(join(dir, "garden", "note.md"), "other");
  writeFileSync(join(dir, "root.md"), "root");
  const shared = save(dir, "Two folders");
  git(dir, "branch", "other");
  writeFileSync(join(dir, "garden", "note.md"), "older turn");
  save(dir, "desk: worker's turn on assignment");
  git(dir, "branch", "turn");
  git(dir, "commit", "--allow-empty", "-qm", "t3 checkpoint");
  git(dir, "update-ref", "refs/t3/orchestration-v2/checkpoints/one", "HEAD");
  git(dir, "reset", "--hard", "HEAD~3");
  const note = join(dir, "garden", "note.md");
  writeFileSync(note, "staged");
  git(dir, "add", "-A");
  writeFileSync(note, "unsaved");
  const index = readFileSync(join(dir, ".git", "index"));
  const before = git(dir, "rev-list", "--all");
  await convertAgentNotes(o);
  expect(read(note)).toBe("unsaved");
  expect(existsSync(join(dir, ".git"))).toBe(false);
  const text = read(page(dir));
  expect(text).toContain(`Plan the garden (${id.slice(0, 12)})`);
  expect(text).toContain("garden/old.md");
  expect(text).toContain("Automatic turns: 2");
  expect(text).not.toContain("worker's turn on");
  const root = read(join(dir, "log", "history-before-2027-01.md"));
  expect(root).toContain("Empty checkpoint");
  expect(root).toContain(shared.slice(0, 12));
  expect(root).not.toContain("t3 checkpoint");
  expect(text).not.toContain(shared.slice(0, 12));
  const backup = join(
    backups(o.stateDir),
    readdirSync(backups(o.stateDir)).find(
      (name) => name.startsWith("agent-notes-") && name !== "agent-notes-month"
    ) ?? ""
  );
  expect(readFileSync(join(backup, "notes.git", "index"))).toEqual(index);
  const copy = join(o.stateDir, "copy");
  git(o.stateDir, "clone", "--mirror", join(backup, "notes.bundle"), copy);
  expect(git(copy, "rev-list", "--all")).toBe(before);
  expect(git(copy, "show", `${id}:garden/old.md`)).toBe("draft");
  git(dir, "init", "-q");
  save(dir, "New unrelated work");
  await convertAgentNotes(o);
  expect(existsSync(join(dir, ".git"))).toBe(true);
});

test("remote, owner data and active service are left alone", async () => {
  const o = fixture();
  example(o.notes);
  const token = takeOwned(o.lock);
  if (token === null) throw new Error("Cannot lock fixture");
  try {
    await expect(convertAgentNotes(o)).rejects.toThrow("busy");
  } finally {
    releasePath(o.lock, token);
  }
  await convertAgentNotes({ ...o, dataDir: o.notes });
  expect(existsSync(join(o.notes, ".git"))).toBe(true);
  const other = fixture();
  example(other.notes);
  git(other.notes, "remote", "add", "origin", "https://example.test/notes");
  await convertAgentNotes(other);
  expect(existsSync(join(other.notes, ".git"))).toBe(true);
  expect(existsSync(page(other.notes))).toBe(false);
});

test("only empty local project metadata moves, even with no notes folder", async () => {
  const o = fixture();
  const project = (id: string) => join(o.stateDir, "projects", id);
  for (const id of ["empty", "code", "staged", "remote"]) {
    const dir = project(id);
    repo(dir);
    writeFileSync(join(dir, "plan.md"), "plan");
  }
  save(project("code"), "Code");
  git(project("staged"), "add", "-A");
  git(
    project("remote"),
    "remote",
    "add",
    "origin",
    "https://example.test/project"
  );
  await convertAgentNotes(o);
  for (const id of ["empty", "code", "staged", "remote"]) {
    expect(existsSync(join(project(id), ".git"))).toBe(id !== "empty");
    expect(read(join(project(id), "plan.md"))).toBe("plan");
  }
});

for (const stop of [
  "bundle",
  "verified",
  "page",
  "published",
  "pages",
  "moved",
  "project",
]) {
  test(`restart after ${stop} completes once across a month boundary`, async () => {
    const o = fixture();
    const id = example(o.notes);
    mkdirSync(join(o.notes, "orchard"));
    writeFileSync(join(o.notes, "orchard", "tree.md"), "pear");
    save(o.notes, "Plant a tree");
    const project = join(o.stateDir, "projects", "empty");
    repo(project);
    await expect(
      convertAgentNotes({
        ...o,
        checkpoint: (step) => {
          if (step === stop) throw new Error("interrupted");
        },
      })
    ).rejects.toThrow("interrupted");
    expect(existsSync(notesReceipt(o.stateDir))).toBe(false);
    await convertAgentNotes({ ...o, now: () => Date.UTC(2027, 1, 1) });
    const log = join(o.notes, "garden", "log");
    expect(readdirSync(log)).toHaveLength(1);
    expect(
      read(join(log, readdirSync(log)[0] ?? "")).split(id.slice(0, 12))
    ).toHaveLength(2);
    expect(readdirSync(join(o.notes, "orchard", "log"))).toEqual(
      readdirSync(log)
    );
    expect(existsSync(join(project, ".git"))).toBe(false);
    expect(existsSync(join(o.notes, ".git"))).toBe(false);
  });
}

test("a broken bundle and a conflicting page leave the original intact", async () => {
  const o = fixture();
  const id = example(o.notes);
  await expect(
    convertAgentNotes({
      ...o,
      checkpoint: (step, bundle) => {
        if (step === "bundle" && bundle !== undefined) {
          writeFileSync(bundle, readFileSync(bundle).subarray(0, -10));
        }
      },
    })
  ).rejects.toThrow();
  expect(existsSync(page(o.notes))).toBe(false);
  mkdirSync(join(o.notes, "garden", "log"));
  writeFileSync(page(o.notes), "mine");
  await expect(convertAgentNotes(o)).rejects.toThrow("differs");
  expect(read(page(o.notes))).toBe("mine");
  expect(git(o.notes, "show", `${id}:garden/old.md`)).toBe("draft");
});

test("an older export without a receipt waits until after restore to touch external notes", async () => {
  const o = fixture();
  example(o.notes);
  const previous = readSettings();
  const out = join(o.stateDir, "export");
  const archive = join(o.stateDir, "archive");
  mkdirSync(archive);
  try {
    setSettings({ agentService: { agentsRepo: o.notes } });
    await stage(out, archive);
  } finally {
    writeSettings(SETTINGS, previous);
  }
  const state = join(o.stateDir, "restored");
  await restore(out, {
    data: o.dataDir,
    state,
    archive: join(o.stateDir, "restored-archive"),
  });
  expect(existsSync(notesReceipt(state))).toBe(false);
  expect(existsSync(join(o.notes, ".git"))).toBe(true);
  await convertAgentNotes({
    ...o,
    stateDir: state,
    notes: readSettings(join(state, "settings.json")).agentService?.agentsRepo,
  });
  expect(read(page(o.notes))).toContain("Plan the garden");
});
