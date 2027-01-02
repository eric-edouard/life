import { Database } from "bun:sqlite";
import { describe, expect, it, spyOn, test } from "bun:test";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { STORE_VERSION } from "../../agent-service-reads/agent-service-shape";
import { readJson } from "../../core/files";
import { sha256Of } from "../../core/hash";
import {
  AGENT_SERVICE_STORE,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  PROJECT_WORK_FOLDERS,
} from "../../core/paths";
import { WINDOWS } from "../../core/platform";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { withScreenArchive } from "../../sources/archive/archive-store";
import {
  keepScreenWords,
  readScreenWordRows,
} from "../../sources/screen/screen-words";
import { designCatalogAt } from "../design/design-catalog-store";
import { isSetUp } from "../setup/init";
import type { Manifest } from "./export";
import { linesIn, rowsIn, stage } from "./export";
import { putRestoredFiles, restore } from "./restore";

const temp = (name: string) => mkdtempSync(join(tmpdir(), `life-${name}-`));

/** A test install's export, with an archive of two WhatsApp messages. */
async function exported() {
  const archive = temp("archive");
  const db = new Database(join(archive, "whatsapp.sqlite"));
  db.run("create table messages (id text)");
  db.run("insert into messages values ('a'), ('b')");
  db.close();
  const dir = join(temp("export"), "out");
  await stage(dir, archive);
  return dir;
}

const install = () => ({
  archive: join(temp("to"), "archive"),
  data: join(temp("to"), "data"),
  state: join(temp("to"), "state"),
});

test("an export comes back whole into a new install: the same lines, the same rows", async () => {
  const dir = await exported();
  const to = install();
  const sibling = `${to.data}.importing`;
  mkdirSync(sibling);
  writeFileSync(join(sibling, "keep"), "original");
  const r = await restore(dir, to);
  expect(readFileSync(join(sibling, "keep"), "utf-8")).toBe("original");
  expect(r.files).toBeGreaterThan(0);
  expect(linesIn(to.data)).toEqual(linesIn(join(dir, "data")));
  expect(rowsIn(join(to.archive, "whatsapp.sqlite"))).toEqual({ messages: 2 });
  expect(Object.keys(linesIn(OWNER_DATA_DIR)).length).toBeGreaterThan(0);
});

test("screen-words-backup: the words of his screen are in a backup and come back beside Screen Time's rows", async () => {
  const archive = temp("archive");
  withScreenArchive(archive, (a) =>
    a.appendEvents([
      {
        at: "2026-12-20T08:00:00.000Z",
        bundle: "com.example.reader",
        device: "mac",
        domain: "",
        seenAt: "2026-12-20T08:00:05.000Z",
        starting: 1,
        stream: "app",
        visit: "",
      },
    ])
  );
  keepScreenWords(
    {
      app: "com.example.reader",
      appName: "Reader",
      lines: ["Ferry at dawn"],
      title: "Quay",
    },
    { dir: archive, now: new Date("2026-12-23T09:00:00.000Z") }
  );
  const dir = join(temp("export"), "out");
  await stage(dir, archive);
  const to = install();
  await restore(dir, to);
  expect(rowsIn(join(to.archive, "screen.sqlite"))).toEqual({
    events: 1,
    screen_words: 1,
  });
  const words: string[] = [];
  readScreenWordRows({ dir: to.archive }, (row) => {
    words.push(row.words);
    return undefined;
  });
  expect(words).toEqual(["Ferry at dawn"]);
});

test("an export of an install with no archive store yet comes back with an empty archive", async () => {
  const dir = join(temp("export"), "out");
  await stage(dir, temp("archive"));
  const to = install();
  await restore(dir, to);
  expect(linesIn(to.data)).toEqual(linesIn(join(dir, "data")));
  expect(readdirSync(to.archive)).toEqual([]);
});

test("an import changes nothing when a file is not as exported, his data is there, or the archive holds less", async () => {
  const dir = await exported();
  // A file changed after the export.
  const changed = install();
  const manifest = readJson<Manifest>(join(dir, "manifest.json"));
  const one = manifest?.files.find((f) => f.path.endsWith(".jsonl"))?.path;
  if (one === undefined) {
    throw new Error("Expected a jsonl file in manifest");
  }
  const original = readFileSync(join(dir, one));
  appendFileSync(join(dir, one), "{}\n");
  await expect(restore(dir, changed)).rejects.toThrow("not as exported");
  writeFileSync(join(dir, one), original);
  // His data already there.
  const full = install();
  mkdirSync(full.data, { recursive: true });
  writeFileSync(join(full.data, "x"), "his");
  await expect(restore(dir, full)).rejects.toThrow("not empty");
  // An archive that exists but holds fewer rows: never written to.
  const thin = install();
  mkdirSync(thin.archive, { recursive: true });
  const db = new Database(join(thin.archive, "whatsapp.sqlite"));
  db.run("create table messages (id text)");
  db.run("insert into messages values ('a')");
  db.close();
  await expect(restore(dir, thin)).rejects.toThrow("fewer rows");
  expect(rowsIn(join(thin.archive, "whatsapp.sqlite"))).toEqual({
    messages: 1,
  });
});

test("an import that fails partway leaves nothing: no data, no half-made install, nothing beside it", async () => {
  const dir = await exported();
  const m = readJson<Manifest>(join(dir, "manifest.json"));
  // The last file listed is changed: everything before it was checked and copied aside.
  const last = m?.files.at(-1)?.path;
  if (last === undefined) {
    throw new Error("Expected files in manifest");
  }
  appendFileSync(join(dir, last), "x");
  const to = install();
  await expect(restore(dir, to)).rejects.toThrow("not as exported");
  expect(isSetUp(to.data)).toBe(false);
  for (const path of Object.values(to)) {
    expect(readdirSync(dirname(path))).toEqual([]);
  }
});

test("an archive folder with media but no store is never wiped: the import is refused", async () => {
  const dir = await exported();
  const to = install();
  mkdirSync(join(to.archive, "media"), { recursive: true });
  writeFileSync(join(to.archive, "media", "photo.jpg"), "jpeg");
  await expect(restore(dir, to)).rejects.toThrow("no store");
  expect(readFileSync(join(to.archive, "media", "photo.jpg"), "utf-8")).toBe(
    "jpeg"
  );
});

test("an import that stopped while moving in runs again: its own state files left there pass", async () => {
  const dir = await exported();
  const to = install();
  // The settings already moved in by the earlier try, as exported.
  mkdirSync(to.state, { recursive: true });
  copyFileSync(
    join(dir, "state", "settings.json"),
    join(to.state, "settings.json")
  );
  await restore(dir, to);
  expect(isSetUp(to.data)).toBe(true);
  // Settings of another install are refused.
  const other = install();
  mkdirSync(other.state, { recursive: true });
  writeFileSync(join(other.state, "settings.json"), "{}");
  await expect(restore(dir, other)).rejects.toThrow("holds another file");
});

// Verdict on PR 831: notes were placed after a check made before the whole export was hashed; a note written there
// meanwhile was overwritten. Each note is made only where nothing is.
test("a note another writer puts in place after the check is kept, and the notes this import made are taken back", async () => {
  const at = temp("race");
  const ours = join(at, "ours.md");
  writeFileSync(ours, "Test notes: ours");
  const sha256 = await sha256Of(ours);
  const first = join(at, "agents", "asg_1", "NOTES.md");
  const second = join(at, "agents", "asg_2", "NOTES.md");
  mkdirSync(dirname(second), { recursive: true });
  writeFileSync(second, "Test notes: written meanwhile");
  await expect(
    putRestoredFiles([
      { from: ours, sha256, to: first },
      { from: ours, sha256, to: second },
    ])
  ).rejects.toThrow("holds other notes");
  expect(readFileSync(second, "utf-8")).toBe("Test notes: written meanwhile");
  expect(existsSync(first)).toBe(false);
  // The same bytes there pass, kept as they are.
  writeFileSync(second, "Test notes: ours");
  await putRestoredFiles([
    { from: ours, sha256, to: first },
    { from: ours, sha256, to: second },
  ]);
  expect(readFileSync(first, "utf-8")).toBe("Test notes: ours");
});

// Confirm on PR 831: the rollback took back a note by its path, someone's edit with it, and a failure other than a
// conflict (a folder it could not make) left the notes made before it.
test("a failed note placement takes back only the notes it made that still hold its bytes, whatever failed", async () => {
  const at = temp("rollback");
  const ours = join(at, "ours.md");
  writeFileSync(ours, "Test notes: ours");
  const sha256 = await sha256Of(ours);
  const note = (asg: string) => join(at, "agents", asg, "NOTES.md");
  // A folder it cannot make: a file stands where it would be.
  writeFileSync(join(at, "agents-file"), "");
  await expect(
    putRestoredFiles([
      { from: ours, sha256, to: note("asg_1") },
      { from: ours, sha256, to: join(at, "agents-file", "NOTES.md") },
    ])
  ).rejects.toThrow();
  expect(existsSync(note("asg_1"))).toBe(false);
  // The first note edited by someone while the second is checked: the edit stays.
  mkdirSync(dirname(note("asg_3")), { recursive: true });
  writeFileSync(note("asg_3"), "Test notes: another writer's");
  const hash = await import("../../core/hash");
  const real = hash.sha256Of;
  const spy = spyOn(hash, "sha256Of").mockImplementationOnce((p) => {
    writeFileSync(note("asg_2"), "Test notes: edited meanwhile");
    return real(p);
  });
  try {
    await expect(
      putRestoredFiles([
        { from: ours, sha256, to: note("asg_2") },
        { from: ours, sha256, to: note("asg_3") },
      ])
    ).rejects.toThrow("holds other notes");
  } finally {
    spy.mockRestore();
  }
  expect(readFileSync(note("asg_2"), "utf-8")).toBe(
    "Test notes: edited meanwhile"
  );
  expect(readFileSync(note("asg_3"), "utf-8")).toBe(
    "Test notes: another writer's"
  );
});

const checkpointedUpload = async (): Promise<Buffer<ArrayBuffer>> => {
  const file = join(temp("upload"), "example");
  const db = new Database(file);
  db.run(
    "pragma journal_mode=wal; create table t (a); insert into t values (1); pragma wal_checkpoint(truncate)"
  );
  db.close();
  return await readFile(file);
};

describe("project uploads", () => {
  it("restore-project-exclusive: a checkpointed WAL upload needs no SQLite reader", async () => {
    const project = join(PROJECT_WORK_FOLDERS, "upload");
    await mkdir(project, { recursive: true });
    const bytes = await checkpointedUpload();
    await writeFile(join(project, "example"), bytes);
    const dir = await exported();
    const to = install();
    await restore(dir, to);
    expect(
      await readFile(join(to.state, "projects/upload/example"))
    ).toStrictEqual(bytes);
    await rm(project, { recursive: true });
  });
});

test("restore-project-exclusive: project files survive races and SQLite attachments retain their bytes", async () => {
  const project = join(PROJECT_WORK_FOLDERS, "bakery-page");
  await mkdir(project, { recursive: true });
  const source = join(project, "attachment");
  const db = new Database(source);
  db.run("create table data (a)");
  db.close();
  const original = await readFile(source);
  await writeFile(`${source}-journal`, "metadata");
  const magicBytes = 8;
  const binary = Buffer.concat([
    Buffer.alloc(magicBytes),
    Buffer.from("metadata"),
  ]);
  await writeFile(join(project, "binary"), original);
  await writeFile(join(project, "binary-journal"), binary);
  await writeFile(join(project, "standalone.sqlite"), original);
  await writeFile(join(project, "PLAN.md"), "plan");
  const dir = await exported();
  await rm(project, { recursive: true });
  const to = install();
  const at = join(to.state, "projects", "bakery-page", "attachment");
  await mkdir(dirname(at), { recursive: true });
  await writeFile(at, "existing");
  await expect(restore(dir, to)).rejects.toThrow("holds another file");
  await rm(at);
  const hash = await import("../../core/hash");
  const real = hash.sha256Of;
  const spy = spyOn(hash, "sha256Of").mockImplementationOnce(async (p) => {
    await writeFile(at, "concurrent");
    return await real(p);
  });
  try {
    await expect(restore(dir, to)).rejects.toThrow("holds another file");
  } finally {
    spy.mockRestore();
  }
  expect(await readFile(at, "utf-8")).toBe("concurrent");
  expect(existsSync(to.data)).toBe(false);
  await rm(at);
  await writeFile(join(dirname(at), "PLAN.md"), "plan");
  await restore(dir, to);
  expect(await readFile(at)).toStrictEqual(original);
  expect(await readFile(join(dirname(at), "binary"))).toStrictEqual(original);
  expect(await readFile(join(dirname(at), "binary-journal"))).toStrictEqual(
    binary
  );
  expect(await readFile(join(dirname(at), "standalone.sqlite"))).toStrictEqual(
    original
  );
  expect(await readFile(join(dirname(at), "PLAN.md"), "utf-8")).toBe("plan");
  expect(await readFile(`${at}-journal`, "utf-8")).toBe("metadata");
});

test("the existing backup restores the catalog's undo history", async () => {
  const original = designCatalogAt();
  try {
    await original.change(
      {
        kind: "set",
        name: "answer.body.size",
        value: "21",
      },
      { allowedBy: "Change the design", from: "terminal" }
    );
    await original.change(
      {
        kind: "set",
        name: "answer.body.size",
        value: "28",
      },
      { allowedBy: "Change the design", from: "terminal" }
    );
    const to = install();
    await restore(await exported(), to);
    const restored = designCatalogAt(to.state);
    expect(restored.read()).toEqual(original.read());
    await restored.change(
      { kind: "undo" },
      { allowedBy: "Undo the design", from: "terminal" }
    );
    expect(restored.read().basics["answer.body.size"]).toBe("21");
  } finally {
    rmSync(join(LIFE_STATE_DIR, "design-history.jsonl"), { force: true });
  }
});

/** An export with an archive containing both DB rows and a media file. */
async function exportedWithMedia() {
  const archive = temp("archive-media");
  const db = new Database(join(archive, "whatsapp.sqlite"));
  db.run("create table messages (id text, body text)");
  db.run("insert into messages values ('a', 'hello'), ('b', 'world')");
  db.close();
  mkdirSync(join(archive, "media", "Media"), { recursive: true });
  writeFileSync(join(archive, "media", "Media", "photo.jpg"), "jpeg-bytes");
  const dir = join(temp("export-media"), "out");
  await stage(dir, archive);
  return dir;
}

test("an occupied archive with equal or higher row count but different content or missing/corrupt media is rejected read-only; matching superset passes", async () => {
  const dir = await exportedWithMedia();

  // 1. Higher row count (3 >= 2) but mismatched row content -> rejected, archive untouched.
  const wrongRows = install();
  mkdirSync(join(wrongRows.archive, "media", "Media"), { recursive: true });
  writeFileSync(
    join(wrongRows.archive, "media", "Media", "photo.jpg"),
    "jpeg-bytes"
  );
  const badDb = new Database(join(wrongRows.archive, "whatsapp.sqlite"));
  badDb.run("create table messages (id text, body text)");
  badDb.run(
    "insert into messages values ('x', 'other'), ('y', 'other'), ('z', 'other')"
  );
  badDb.close();
  await expect(restore(dir, wrongRows)).rejects.toThrow(
    "does not hold exported content"
  );
  expect(rowsIn(join(wrongRows.archive, "whatsapp.sqlite"))).toEqual({
    messages: 3,
  });

  // 2. Superset rows ('a', 'b', 'c') but missing required media -> rejected.
  const missingMedia = install();
  mkdirSync(missingMedia.archive, { recursive: true });
  const supDb1 = new Database(join(missingMedia.archive, "whatsapp.sqlite"));
  supDb1.run("create table messages (id text, body text)");
  supDb1.run(
    "insert into messages values ('a', 'hello'), ('b', 'world'), ('c', 'newer')"
  );
  supDb1.close();
  await expect(restore(dir, missingMedia)).rejects.toThrow(
    "missing media/Media/photo.jpg"
  );

  // 3. Superset rows + wrong media bytes -> rejected.
  mkdirSync(join(missingMedia.archive, "media", "Media"), { recursive: true });
  writeFileSync(
    join(missingMedia.archive, "media", "Media", "photo.jpg"),
    "corrupted-bytes"
  );
  await expect(restore(dir, missingMedia)).rejects.toThrow(
    "does not match exported media"
  );

  // 4. Superset rows + exact matching media -> accepted, archive kept untouched.
  writeFileSync(
    join(missingMedia.archive, "media", "Media", "photo.jpg"),
    "jpeg-bytes"
  );
  const result = await restore(dir, missingMedia);
  expect(result.kept).toBe(missingMedia.archive);
  expect(rowsIn(join(missingMedia.archive, "whatsapp.sqlite"))).toEqual({
    messages: 3,
  });
});

test("an occupied archive accepts advanced mutable cursors (bridged copied.stream and gmail cursors) and rejects regressed ones", async () => {
  const archive = temp("archive-cursors");
  const line = new Database(join(archive, "line.sqlite"));
  line.run("create table messages (id text, text text)");
  line.run("create table copied (stream integer not null)");
  line.run("insert into messages values ('m1', 'hi')");
  line.run("insert into copied values (100)");
  line.close();

  const gmail = new Database(join(archive, "gmail.sqlite"));
  gmail.run("create table messages (id text, text text)");
  gmail.run(
    "create table cursors (account text primary key, page text, done integer not null)"
  );
  gmail.run("insert into messages values ('g1', 'hello')");
  gmail.run(
    "insert into cursors values ('ada@example.test', 'p1', 0), ('done@example.test', '', 1)"
  );
  gmail.close();

  const dir = join(temp("export-cursors"), "out");
  await stage(dir, archive);

  // Regressed copied.stream (50 < 100) is rejected.
  const regressedCopied = install();
  mkdirSync(regressedCopied.archive, { recursive: true });
  copyFileSync(
    join(archive, "line.sqlite"),
    join(regressedCopied.archive, "line.sqlite")
  );
  copyFileSync(
    join(archive, "gmail.sqlite"),
    join(regressedCopied.archive, "gmail.sqlite")
  );
  const badLine = new Database(join(regressedCopied.archive, "line.sqlite"));
  badLine.run("delete from copied");
  badLine.run("insert into copied values (50)");
  badLine.close();
  await expect(restore(dir, regressedCopied)).rejects.toThrow(
    "does not hold exported content (copied)"
  );

  // Regressed gmail cursor done (0 < 1) is rejected.
  const regressedGmail = install();
  mkdirSync(regressedGmail.archive, { recursive: true });
  copyFileSync(
    join(archive, "line.sqlite"),
    join(regressedGmail.archive, "line.sqlite")
  );
  copyFileSync(
    join(archive, "gmail.sqlite"),
    join(regressedGmail.archive, "gmail.sqlite")
  );
  const badGmail = new Database(join(regressedGmail.archive, "gmail.sqlite"));
  badGmail.run(
    "update cursors set done = 0 where account = 'done@example.test'"
  );
  badGmail.close();
  await expect(restore(dir, regressedGmail)).rejects.toThrow(
    "does not hold exported content (cursors)"
  );

  // Advanced copied.stream (250 >= 100) and advanced gmail cursors (page moved, done 0 -> 1) pass.
  const advanced = install();
  mkdirSync(advanced.archive, { recursive: true });
  copyFileSync(
    join(archive, "line.sqlite"),
    join(advanced.archive, "line.sqlite")
  );
  copyFileSync(
    join(archive, "gmail.sqlite"),
    join(advanced.archive, "gmail.sqlite")
  );
  const advLine = new Database(join(advanced.archive, "line.sqlite"));
  advLine.run("insert into messages values ('m2', 'newer')");
  advLine.run("delete from copied");
  advLine.run("insert into copied values (250)");
  advLine.close();
  const advGmail = new Database(join(advanced.archive, "gmail.sqlite"));
  advGmail.run("insert into messages values ('g2', 'newer mail')");
  advGmail.run(
    "update cursors set page = 'p2', done = 1 where account = 'ada@example.test'"
  );
  advGmail.close();

  const ok = await restore(dir, advanced);
  expect(ok.kept).toBe(advanced.archive);

  // Generation-scoped cursor reset (newer homeserverId, lower copied.stream, all exported messages intact) passes.
  const genReset = install();
  mkdirSync(genReset.archive, { recursive: true });
  mkdirSync(genReset.state, { recursive: true });
  copyFileSync(
    join(archive, "line.sqlite"),
    join(genReset.archive, "line.sqlite")
  );
  copyFileSync(
    join(archive, "gmail.sqlite"),
    join(genReset.archive, "gmail.sqlite")
  );
  const resetLine = new Database(join(genReset.archive, "line.sqlite"));
  resetLine.run("insert into messages values ('m3', 'post-move')");
  resetLine.run("delete from copied");
  resetLine.run("insert into copied values (5)");
  resetLine.close();
  writeFileSync(
    join(genReset.state, "archive-line-gen.json"),
    JSON.stringify({ cutoverTs: 1_800_000_000_000, homeserverId: "hs-new" })
  );
  const okReset = await restore(dir, genReset);
  expect(okReset.kept).toBe(genReset.archive);
});

/** A rehearsal's restore: an export holding the agent service's v8 store, restored into a fresh, separate root. */
async function rehearsedRestore() {
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  const agentService = new Database(AGENT_SERVICE_STORE, { create: true });
  agentService.run(`${SCHEMA}; pragma user_version=${STORE_VERSION}`);
  agentService.run(
    "insert into assignment(id,agent_id,opened_at,opened_by,closed_at) values ('asg_state_0001','worker','01','owner','02')"
  );
  agentService.run(
    "insert into assignment(id,agent_id,opened_at,opened_by,closed_at) values ('asg_ext_0001','worker','01','owner','02')"
  );
  agentService.close();

  let exportDir = "";
  try {
    exportDir = await exportedWithMedia();
  } finally {
    rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  }

  // Restore into a completely fresh, separate root directory.
  const root = temp("restored-root");
  const to = {
    archive: join(root, "machine", "archive"),
    data: join(root, "data"),
    state: join(root, "state"),
  };
  await restore(exportDir, to);
  return { root, to };
}

// Full `AGENT_SERVICE_STORE` `stage()` + `restore()` exercises real SQLite `VACUUM INTO`, `integrity_check`, and multi-file copies (1.1-3.3 s normally on Windows runners, >5 s under I/O spikes).
const SERVICE_RESTORE_TIMEOUT = 30_000;

test(
  "disposable restore rehearsal: export -> restore to new root -> v8 store survives",
  async () => {
    const { root, to } = await rehearsedRestore();
    const restoredAgentService = new Database(
      join(to.state, "agent-service", "agent-service.sqlite"),
      {
        readonly: true,
      }
    );
    try {
      expect(
        restoredAgentService
          .query<{ id: string }, []>("select id from assignment order by id")
          .all()
      ).toEqual([{ id: "asg_ext_0001" }, { id: "asg_state_0001" }]);
    } finally {
      restoredAgentService.close();
    }
    rmSync(root, { force: true, recursive: true });
  },
  SERVICE_RESTORE_TIMEOUT
);

// Its fake restic is a shell script, so not on Windows, where `backup-round-trip.test.ts` backs up and restores with the
// packaged restic (a backup after a restore is not run there).
test.skipIf(WINDOWS)(
  "disposable restore rehearsal: the restored install's next backup succeeds",
  async () => {
    const { root, to } = await rehearsedRestore();
    // Re-attach backup key + repo in the restored install and run `bun life backup` cleanly.
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    const resticLog = join(root, "restic.log");
    writeFileSync(
      join(bin, "restic"),
      `#!/bin/sh
echo "$@" >> '${resticLog}'
case "$1" in
  cat) echo "Fatal: repository does not exist" >&2; exit 10;;
  backup) echo '{"total_bytes_processed":128,"backup_end":"2026-10-25T12:00:00.000Z","snapshot_id":"rehearse1234"}';;
  tag) echo '{"message_type":"changed","old_snapshot_id":"rehearse1234","new_snapshot_id":"rehearse1234-complete"}';;
esac
exit 0
`,
      { mode: 0o755 }
    );
    writeFileSync(join(to.state, "backup.key"), "rehearsal-backup-key\n");
    const settingsPath = join(to.state, "settings.json");
    writeFileSync(
      settingsPath,
      JSON.stringify({
        ...JSON.parse(readFileSync(settingsPath, "utf-8")),
        backup: { repository: join(root, "repo") },
      })
    );
    const nextBackup = Bun.spawnSync(
      [
        "bun",
        join(import.meta.dir, "../../agent-service/life-entry.ts"),
        "backup",
      ],
      {
        env: {
          ...process.env,
          HOME: root,
          LIFE_MACHINE_DIR: join(root, "machine"),
          LIFE_OWNER_DATA_DIR: to.data,
          LIFE_STATE_DIR: to.state,
          NODE_ENV: "",
          PATH: `${bin}:${process.env.PATH}`,
        },
      }
    );
    expect(nextBackup.exitCode).toBe(0);
    const calls = readFileSync(resticLog, "utf-8").trim().split("\n");
    expect(calls[0]).toBe("cat config");
    expect(calls[1]).toBe("init");
    expect(calls[2]).toContain(
      "backup --json --quiet --tag daily --tag life --host life"
    );
    expect(calls[3]).toBe("check --read-data-subset=5%");
    expect(calls[4]).toBe("tag --add complete rehearse1234 --json");
    rmSync(root, { force: true, recursive: true });
  },
  60_000
);

describe("developer reporting", (): void => {
  it("a restore reuses no install ID and keeps his Off", async (): Promise<void> => {
    const previous = readSettings();
    setSettings({
      reporting: {
        analytics: false,
        diagnostics: [crypto.randomUUID(), 0],
      },
    });
    const dir = await exported();
    expect(readSettings().reporting).toBeDefined();
    writeSettings(SETTINGS, previous);
    const to = install();
    await restore(dir, to);
    expect(
      readSettings(join(to.state, "settings.json")).reporting
    ).toStrictEqual({ analytics: false });
  });
  it("a restore keeps his no to setup progress, which holds no ID", async (): Promise<void> => {
    const previous = readSettings();
    setSettings({
      reporting: { analytics: [crypto.randomUUID(), 0], setup: false },
    });
    const dir = await exported();
    writeSettings(SETTINGS, previous);
    const to = install();
    await restore(dir, to);
    expect(
      readSettings(join(to.state, "settings.json")).reporting
    ).toStrictEqual({ setup: false });
  });
});

describe("restore staging", () => {
  it("refuses an altered staged copy before installing any part", async () => {
    const dir = await exported();
    const to = install();
    const hash = await import("../../core/hash");
    const real = hash.sha256Of;
    const spy = spyOn(hash, "sha256Of").mockImplementation(async (path) => {
      if (path.startsWith(join(dirname(to.data), ".importing-"))) {
        await writeFile(path, "changed");
      }
      return await real(path);
    });
    try {
      await expect(restore(dir, to)).rejects.toThrow("Staged copy of data/");
      for (const path of Object.values(to)) {
        expect(readdirSync(dirname(path))).toEqual([]);
      }
    } finally {
      spy.mockRestore();
    }
  });
});

describe("current service restore", (): void => {
  for (const statement of [
    "pragma user_version=99",
    "create table decision_owner(id text)",
    "drop table assignment",
  ]) {
    it(
      `refuses an incompatible current store before publication: ${statement}`,
      async (): Promise<void> => {
        const to = install();
        const dir = await serviceExport(statement);
        await expect(restore(dir, to)).rejects.toThrow(
          "Unsupported restored service store"
        );
        expect(
          [to.state, to.archive, to.data].some((path) => existsSync(path))
        ).toBe(false);
      },
      SERVICE_RESTORE_TIMEOUT
    );
  }
});
const serviceExport = async (statement: string): Promise<string> => {
  await mkdir(dirname(AGENT_SERVICE_STORE), { recursive: true });
  try {
    {
      using db = new Database(AGENT_SERVICE_STORE, { create: true });
      db.run(`${SCHEMA};pragma user_version=${STORE_VERSION};${statement}`);
    }
    return await exported();
  } finally {
    await rm(dirname(AGENT_SERVICE_STORE), { recursive: true, force: true });
  }
};

test("an older export holding the embedded T3 server's folder restores without it, and says so", async () => {
  const dir = await exported();
  const canary = "CANARY-made-up-t3-secret-41bd";
  const t3 = join(dir, "state", "agent-service", "t3");
  mkdirSync(join(t3, "userdata"), { recursive: true });
  writeFileSync(join(t3, "userdata", "settings.json"), `{"key":"${canary}"}`);
  writeFileSync(join(t3, "auth.json"), `{"token":"${canary}"}`);
  const store = new Database(join(t3, "state.sqlite"));
  store.run("create table journal (said text)");
  store.run(`insert into journal values ('${canary}')`);
  store.close();
  const manifestFile = join(dir, "manifest.json");
  const m = readJson<Manifest>(manifestFile);
  if (m === undefined) {
    throw new Error("Expected manifest.json");
  }
  for (const p of ["userdata/settings.json", "auth.json", "state.sqlite"]) {
    const path = `state/agent-service/t3/${p}`;
    const sha256 = await sha256Of(join(dir, path));
    m.files.push({ mtime: 0, path, sha256, size: 1 });
  }
  // A count that would never match: the folder is not even counted.
  m.counts.rows["state/agent-service/t3/state.sqlite"] = { journal: 99 };
  writeFileSync(manifestFile, JSON.stringify(m));
  const to = install();
  const r = await restore(dir, to);
  expect(r.notRestored).toEqual({
    files: 3,
    folder: "state/agent-service/t3",
  });
  expect(existsSync(join(to.state, "agent-service", "t3"))).toBe(false);
  expect(readdirSync(dirname(to.state))).toEqual(["state"]);
  expect(rowsIn(join(to.archive, "whatsapp.sqlite"))).toEqual({ messages: 2 });
});

test(
  "an interrupted restore accepts only its own relocated service store",
  async () => {
    const dir =
      await serviceExport(String.raw`insert into agent (id,name,brief,runtime,role,status,folder,created_at)
 values ('agt_000000000001','Test','Test','pi',null,'active','C:\old\state\agent-service\agents\test','2026-12-01T00:00:00Z')`);
    const to = install();
    await restore(dir, to);
    const file = join(to.state, "agent-service", "agent-service.sqlite");
    const relocated = await sha256Of(file);
    {
      using db = new Database(file, { readonly: true });
      expect(db.query("select folder from agent").get()).toEqual({
        folder: join(to.state, "agent-service", "agents", "test"),
      });
    }
    // Recreate the boundary after state was installed but before data was moved.
    await rm(to.data, { recursive: true });
    await restore(dir, to);
    expect(await sha256Of(file)).toEqual(relocated);
    expect(isSetUp(to.data)).toBe(true);
    await rm(to.data, { recursive: true });
    appendFileSync(file, "unrelated");
    const other = await sha256Of(file);
    await expect(restore(dir, to)).rejects.toThrow("holds another file");
    expect(await sha256Of(file)).toBe(other);
    expect(existsSync(to.data)).toBe(false);
  },
  SERVICE_RESTORE_TIMEOUT
);

test(
  "restore migrates Format-1 older v8 agent-service.sqlite + legacy Flash settings before rehoming, and never restores stray host-update decisions",
  async () => {
    const dir = await exported();
    const manifestFile = join(dir, "manifest.json");
    const m = z
      .looseObject({
        counts: z.looseObject({
          head: z.string().nullable(),
          lines: z.record(z.string(), z.number()),
          rows: z.record(z.string(), z.record(z.string(), z.number())),
        }),
        files: z.array(
          z.object({
            mtime: z.number(),
            path: z.string(),
            sha256: z.string(),
            size: z.number(),
          })
        ),
      })
      .parse(JSON.parse(readFileSync(manifestFile, "utf8")));

    // 1. Place frozen v8 agent-service.sqlite with an internal agent folder needing rehome into the export.
    const serviceRel = "state/agent-service/agent-service.sqlite";
    const serviceExportFile = join(dir, serviceRel);
    mkdirSync(dirname(serviceExportFile), { recursive: true });
    const v8Sql = readFileSync(
      join(
        import.meta.dir,
        "../../../../../fixtures/migrations/v0.14/agent-service-v8.sql"
      ),
      "utf8"
    );
    const seed = new Database(serviceExportFile);
    seed.run(v8Sql);
    seed.run(
      "update agent set folder = '/old/state/agent-service/agents/made-up-1' where id = 'agt_made_up_1'"
    );
    seed.close();
    const serviceSha = await sha256Of(serviceExportFile);
    const serviceSize = readFileSync(serviceExportFile).byteLength;
    m.files = m.files.filter((f) => f.path !== serviceRel);
    m.files.push({
      mtime: 0,
      path: serviceRel,
      sha256: serviceSha,
      size: serviceSize,
    });
    m.counts.rows[serviceRel] = rowsIn(serviceExportFile);

    // 2. Replace exported settings.json with legacy Flash OpenRouter format.
    const settingsRel = "state/settings.json";
    const settingsExportFile = join(dir, settingsRel);
    writeFileSync(
      settingsExportFile,
      JSON.stringify({
        agentService: { agentsRepo: join(dir, "external"), off: true },
        openrouter: {
          model: "~deepseek/deepseek-pro-latest",
          speed: "balanced",
        },
      })
    );
    const settingsSha = await sha256Of(settingsExportFile);
    const settingsSize = readFileSync(settingsExportFile).byteLength;
    m.files = m.files.filter((f) => f.path !== settingsRel);
    m.files.push({
      mtime: 0,
      path: settingsRel,
      sha256: settingsSha,
      size: settingsSize,
    });

    // Older manifests could carry assignment notes. Never publish them to the retired path.
    const note = "notes/asg_example.md";
    mkdirSync(join(dir, "notes"), { recursive: true });
    writeFileSync(join(dir, note), "draft");
    m.files.push({
      mtime: 0,
      path: note,
      sha256: await sha256Of(join(dir, note)),
      size: 5,
    });
    const external = join(dir, "external");
    mkdirSync(join(external, ".git"), { recursive: true });
    writeFileSync(join(external, "keep.md"), "unchanged");
    const untouched = [
      external,
      join(external, ".git"),
      join(external, "keep.md"),
    ];
    for (const path of untouched)
      utimesSync(path, 1_000_000_000, 1_000_000_000);
    const accessTimes = () => untouched.map((path) => statSync(path).atimeMs);
    const beforeRestore = accessTimes();

    // 3. Inject a stray host-update decision file + designated migration backup (must NEVER be restored),
    //    AND a legitimate project file with a similar name (MUST be preserved!).
    const strayRel =
      "state/host-update/decision-f57d44f6-5520-4556-b03b-b9f21cfe2b93.json";
    const strayFile = join(dir, strayRel);
    mkdirSync(dirname(strayFile), { recursive: true });
    writeFileSync(strayFile, JSON.stringify({ action: "update" }));
    m.files.push({
      mtime: 0,
      path: strayRel,
      sha256: await sha256Of(strayFile),
      size: readFileSync(strayFile).byteLength,
    });
    const strayBackupRel = "state/settings.json.before-conversion-old";
    const strayBackupFile = join(dir, strayBackupRel);
    writeFileSync(strayBackupFile, "{}");
    m.files.push({
      mtime: 0,
      path: strayBackupRel,
      sha256: await sha256Of(strayBackupFile),
      size: readFileSync(strayBackupFile).byteLength,
    });
    const projectRel = "state/projects/demo/agent-service-before-launch.md";
    const projectFile = join(dir, projectRel);
    mkdirSync(dirname(projectFile), { recursive: true });
    writeFileSync(projectFile, "# Keep this owner project note\n");
    m.files.push({
      mtime: 0,
      path: projectRel,
      sha256: await sha256Of(projectFile),
      size: readFileSync(projectFile).byteLength,
    });
    writeFileSync(manifestFile, JSON.stringify(m));

    const to = install();
    await restore(dir, to);

    // Stray host-update & designated migration backup files were never restored, while owner's similarly-named project file was preserved!
    expect(existsSync(join(to.state, "host-update"))).toBe(false);
    expect(
      existsSync(join(to.state, "settings.json.before-conversion-old"))
    ).toBe(false);
    expect(
      readFileSync(
        join(to.state, "projects", "demo", "agent-service-before-launch.md"),
        "utf8"
      )
    ).toBe("# Keep this owner project note\n");
    expect(readSettings(join(to.state, "settings.json")).agentService).toEqual({
      off: true,
    });
    expect(accessTimes()).toEqual(beforeRestore);
    expect(readdirSync(external).toSorted()).toEqual([".git", "keep.md"]);
    expect(readFileSync(join(external, "keep.md"), "utf8")).toBe("unchanged");
    // Settings migrated cleanly before publication, and an old backup without `phone.siri` restores with Siri on.
    expect(readSettings(join(to.state, "settings.json")).openrouter).toEqual({
      speed: "balanced",
    });
    expect(readSettings(join(to.state, "settings.json")).phone).toEqual({
      siri: true,
    });
    // Agent-service DB migrated from v8 -> STORE_VERSION AND rehomed its agent folder!
    const restoredDbPath = join(
      to.state,
      "agent-service",
      "agent-service.sqlite"
    );
    const db = new Database(restoredDbPath, { readonly: true });
    try {
      expect(db.query("pragma user_version").values()[0]?.[0]).toBe(
        STORE_VERSION
      );
      expect(
        db.query("select folder from agent where id = 'agt_made_up_1'").get()
      ).toEqual({
        folder: join(to.state, "agent-service", "agents", "made-up-1"),
      });
    } finally {
      db.close();
    }
  },
  SERVICE_RESTORE_TIMEOUT
);

test(
  "restore rehomes managed project agent folders (POSIX and Windows) while preserving custom and relative paths",
  async () => {
    const dir = await serviceExport(String.raw`
insert into agent (id,name,brief,runtime,role,status,folder,created_at) values
  ('agt_proj_mac','Bakery','Bakery','pi',null,'active','/Users/old/Library/Application Support/Life/state/projects/bakery-page','2026-12-01T00:00:00Z'),
  ('agt_proj_win','Travel','Travel','pi',null,'active','C:\Users\old\AppData\Local\Life\state\projects\travel-journal','2026-12-01T00:00:00Z'),
  ('agt_custom_abs','Custom','Custom','pi',null,'active','/Users/old/Work/custom-repo','2026-12-01T00:00:00Z'),
  ('agt_custom_proj','CustomProj','CustomProj','pi',null,'active','/Users/old/projects/not-managed','2026-12-01T00:00:00Z'),
  ('agt_relative','Rel','Rel','pi',null,'active','projects/relative-dir','2026-12-01T00:00:00Z')`);
    const to = install();
    await restore(dir, to);
    const restoredDbPath = join(
      to.state,
      "agent-service",
      "agent-service.sqlite"
    );
    {
      using db = new Database(restoredDbPath, { readonly: true });
      const rows = db
        .query<{ id: string; folder: string }, []>(
          "select id, folder from agent order by id"
        )
        .all();
      expect(rows).toEqual([
        { folder: "/Users/old/Work/custom-repo", id: "agt_custom_abs" },
        { folder: "/Users/old/projects/not-managed", id: "agt_custom_proj" },
        {
          folder: join(to.state, "projects", "bakery-page"),
          id: "agt_proj_mac",
        },
        {
          folder: join(to.state, "projects", "travel-journal"),
          id: "agt_proj_win",
        },
        { folder: "projects/relative-dir", id: "agt_relative" },
      ]);
    }
  },
  SERVICE_RESTORE_TIMEOUT
);

test(
  "restore rejects traversal in managed project agent folders",
  async () => {
    const badDir = await serviceExport(
      "insert into agent (id,name,brief,runtime,role,status,folder,created_at) values ('agt_bad','Bad','Bad','pi',null,'active','/old/state/projects/../escape','2026-12-01T00:00:00Z')"
    );
    await expect(restore(badDir, install())).rejects.toThrow(
      "Invalid restored service path"
    );
  },
  SERVICE_RESTORE_TIMEOUT
);

test("same-day restore replaces an ephemeral state/log/YYYY-MM-DD.jsonl written by the restore process", async () => {
  const logDir = join(LIFE_STATE_DIR, "log");
  const logFile = join(logDir, "2026-12-26.jsonl");
  await mkdir(logDir, { recursive: true });
  await writeFile(logFile, '{"kind":"source.event"}\n');
  try {
    const dir = await exported();
    const to = install();
    const destLog = join(to.state, "log", "2026-12-26.jsonl");
    await mkdir(dirname(destLog), { recursive: true });
    await writeFile(destLog, '{"kind":"restore.started"}\n');

    await restore(dir, to);
    expect(await readFile(destLog, "utf-8")).toBe('{"kind":"source.event"}\n');
  } finally {
    await rm(logFile, { force: true });
  }
});

test("an interrupted restore retries cleanly after staged chat-marks.json migration and still refuses tampered bytes", async () => {
  const dir = await exported();
  const manifestFile = join(dir, "manifest.json");
  const m = z
    .looseObject({
      counts: z.looseObject({
        head: z.string().nullable(),
        lines: z.record(z.string(), z.number()),
        rows: z.record(z.string(), z.record(z.string(), z.number())),
      }),
      files: z.array(
        z.object({
          mtime: z.number(),
          path: z.string(),
          sha256: z.string(),
          size: z.number(),
        })
      ),
    })
    .parse(JSON.parse(readFileSync(manifestFile, "utf8")));

  const marksRel = "state/chat-marks.json";
  const marksExport = join(dir, marksRel);
  writeFileSync(
    marksExport,
    JSON.stringify({
      archiveKinds: ["business"],
      changed: [],
      chats: {},
      people: {},
      seq: 1,
      sources: {},
    })
  );
  m.files = m.files.filter((f) => f.path !== marksRel);
  m.files.push({
    mtime: 0,
    path: marksRel,
    sha256: await sha256Of(marksExport),
    size: readFileSync(marksExport).byteLength,
  });
  writeFileSync(manifestFile, JSON.stringify(m));

  const to = install();
  await restore(dir, to);
  const installedMarks = join(to.state, "chat-marks.json");
  const migratedText = readFileSync(installedMarks, "utf8");
  expect(migratedText).not.toContain("archiveKinds");
  expect(migratedText).toContain("cf_business");

  // Simulate interruption after putState installed the migrated chat-marks.json and before data/ moved in.
  await rm(to.data, { recursive: true });
  await restore(dir, to);
  expect(readFileSync(installedMarks, "utf8")).toBe(migratedText);
  expect(isSetUp(to.data)).toBe(true);

  // Tampered bytes on retry must still fail closed.
  await rm(to.data, { recursive: true });
  writeFileSync(installedMarks, '{"marks":{}}');
  await expect(restore(dir, to)).rejects.toThrow("holds another file");
  expect(existsSync(to.data)).toBe(false);
});
