import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sha256Of } from "../core/hash";
import {
  DESK_STORE,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  PROJECT_WORK_FOLDERS,
} from "../core/paths";
import { insertVersions, openBridged, readBridged } from "../sources/bridged";
import { NETWORKS } from "../sources/networks";
import { migrateMatrixArchive } from "./archive";
import { designCatalogAt } from "./design-catalog-store";
import { linesIn, rowsIn, stage } from "./export";
import { started } from "./init";
import { putNotes, restore } from "./restore";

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
  const r = await restore(dir, to);
  expect(r.files).toBeGreaterThan(0);
  expect(linesIn(to.data)).toEqual(linesIn(join(dir, "data")));
  expect(rowsIn(join(to.archive, "whatsapp.sqlite"))).toEqual({ messages: 2 });
  expect(Object.keys(linesIn(OWNER_DATA_DIR)).length).toBeGreaterThan(0);
});

test("an import changes nothing when a file is not as exported, his data is there, or the archive holds less", async () => {
  const dir = await exported();
  // A file changed after the export.
  const changed = install();
  const file = readFileSync(join(dir, "manifest.json"), "utf8");
  const one = (JSON.parse(file) as { files: { path: string }[] }).files.find(
    (f) => f.path.endsWith(".jsonl")
  )?.path as string;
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
  const m = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as {
    files: { path: string }[];
  };
  // The last file listed is changed: everything before it was checked and copied aside.
  const last = m.files.at(-1)?.path as string;
  appendFileSync(join(dir, last), "x");
  const to = install();
  await expect(restore(dir, to)).rejects.toThrow("not as exported");
  expect(started(to.data)).toBe(false);
  for (const p of [
    to.data,
    to.archive,
    `${to.data}.importing`,
    `${to.archive}.importing`,
    `${to.state}.importing`,
  ]) {
    expect(existsSync(p)).toBe(false);
  }
});

test("an archive folder with media but no store is never wiped: the import is refused", async () => {
  const dir = await exported();
  const to = install();
  mkdirSync(join(to.archive, "media"), { recursive: true });
  writeFileSync(join(to.archive, "media", "photo.jpg"), "jpeg");
  await expect(restore(dir, to)).rejects.toThrow("no store");
  expect(readFileSync(join(to.archive, "media", "photo.jpg"), "utf8")).toBe(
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
  expect(started(to.data)).toBe(true);
  // Settings of another install are refused.
  const other = install();
  mkdirSync(other.state, { recursive: true });
  writeFileSync(join(other.state, "settings.json"), "{}");
  await expect(restore(dir, other)).rejects.toThrow("holds another file");
});

/** An export holding one desk assignment's notes, kept in a test agents folder outside Life's state, and their path. */
async function exportedWithNotes() {
  const agents = temp("agents");
  const notes = join(agents, "assignments", "asg_000000000001", "NOTES.md");
  mkdirSync(dirname(notes), { recursive: true });
  writeFileSync(notes, "Test notes: waiting on Ana");
  mkdirSync(dirname(DESK_STORE), { recursive: true });
  const db = new Database(DESK_STORE, { create: true });
  // Only the columns the export reads of the desk's store.
  db.run("create table assignment (id text, notes_path text)");
  db.run("insert into assignment values ('asg_000000000001', ?)", [notes]);
  db.close();
  let dir = "";
  try {
    dir = await exported();
  } finally {
    rmSync(dirname(DESK_STORE), { force: true, recursive: true });
  }
  return { agents, dir, notes };
}

test("a desk assignment's notes kept outside Life's state travel with the export and come back where its store says, the agents folder gone", async () => {
  const { agents, dir, notes } = await exportedWithNotes();
  rmSync(agents, { force: true, recursive: true });
  await restore(dir, install());
  expect(readFileSync(notes, "utf8")).toBe("Test notes: waiting on Ana");
});

test("an import over other notes at a notes file's place changes nothing; the same notes there pass", async () => {
  const { dir, notes } = await exportedWithNotes();
  writeFileSync(notes, "Older test notes");
  const to = install();
  await expect(restore(dir, to)).rejects.toThrow("holds other notes");
  expect(readFileSync(notes, "utf8")).toBe("Older test notes");
  expect(existsSync(to.data) || existsSync(to.state)).toBe(false);
  writeFileSync(notes, "Test notes: waiting on Ana");
  await restore(dir, to);
  expect(readFileSync(notes, "utf8")).toBe("Test notes: waiting on Ana");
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
    putNotes([
      { from: ours, sha256, to: first },
      { from: ours, sha256, to: second },
    ])
  ).rejects.toThrow("holds other notes");
  expect(readFileSync(second, "utf8")).toBe("Test notes: written meanwhile");
  expect(existsSync(first)).toBe(false);
  // The same bytes there pass, kept as they are.
  writeFileSync(second, "Test notes: ours");
  await putNotes([
    { from: ours, sha256, to: first },
    { from: ours, sha256, to: second },
  ]);
  expect(readFileSync(first, "utf8")).toBe("Test notes: ours");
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
    putNotes([
      { from: ours, sha256, to: note("asg_1") },
      { from: ours, sha256, to: join(at, "agents-file", "NOTES.md") },
    ])
  ).rejects.toThrow();
  expect(existsSync(note("asg_1"))).toBe(false);
  // The first note edited by someone while the second is checked: the edit stays.
  mkdirSync(dirname(note("asg_3")), { recursive: true });
  writeFileSync(note("asg_3"), "Test notes: another writer's");
  const hash = await import("../core/hash");
  const real = hash.sha256Of;
  const spy = spyOn(hash, "sha256Of").mockImplementationOnce((p) => {
    writeFileSync(note("asg_2"), "Test notes: edited meanwhile");
    return real(p);
  });
  try {
    await expect(
      putNotes([
        { from: ours, sha256, to: note("asg_2") },
        { from: ours, sha256, to: note("asg_3") },
      ])
    ).rejects.toThrow("holds other notes");
  } finally {
    spy.mockRestore();
  }
  expect(readFileSync(note("asg_2"), "utf8")).toBe(
    "Test notes: edited meanwhile"
  );
  expect(readFileSync(note("asg_3"), "utf8")).toBe(
    "Test notes: another writer's"
  );
});

test("a project's files come back, never over another file of the same place", async () => {
  const project = join(PROJECT_WORK_FOLDERS, "bakery-page");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "PLAN.md"), "plan");
  const dir = await exported();
  rmSync(PROJECT_WORK_FOLDERS, { force: true, recursive: true });
  const other = install();
  mkdirSync(join(other.state, "projects", "bakery-page"), { recursive: true });
  writeFileSync(join(other.state, "projects", "bakery-page", "PLAN.md"), "x");
  await expect(restore(dir, other)).rejects.toThrow("holds another file");
  const to = install();
  await restore(dir, to);
  const back = join(to.state, "projects", "bakery-page");
  expect(readFileSync(join(back, "PLAN.md"), "utf8")).toBe("plan");
});

test("the existing backup restores the catalog's undo history", async () => {
  const original = designCatalogAt();
  try {
    await original.change({
      kind: "set",
      name: "answer.body.size",
      value: "21",
    });
    await original.change({
      kind: "set",
      name: "answer.body.size",
      value: "28",
    });
    const to = install();
    await restore(await exported(), to);
    const restored = designCatalogAt(to.state);
    expect(restored.read()).toEqual(original.read());
    await restored.change({ kind: "undo" });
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
});

test("disposable restore rehearsal: export -> restore to new root -> rehomed notes_path works -> next backup succeeds", async () => {
  const oldAgents = temp("old-agents");
  const stateNote = join(
    LIFE_STATE_DIR,
    "desk",
    "agents",
    "assignments",
    "asg_state_0001",
    "NOTES.md"
  );
  const extNote = join(oldAgents, "assignments", "asg_ext_0001", "NOTES.md");
  mkdirSync(dirname(stateNote), { recursive: true });
  mkdirSync(dirname(extNote), { recursive: true });
  writeFileSync(stateNote, "State-internal assignment notes");
  writeFileSync(extNote, "External agentsRepo assignment notes");

  mkdirSync(dirname(DESK_STORE), { recursive: true });
  const desk = new Database(DESK_STORE, { create: true });
  desk.run("create table assignment (id text, notes_path text)");
  desk.run("insert into assignment values ('asg_state_0001', ?)", [stateNote]);
  desk.run("insert into assignment values ('asg_ext_0001', ?)", [extNote]);
  desk.close();

  let exportDir = "";
  try {
    exportDir = await exportedWithMedia();
  } finally {
    rmSync(dirname(DESK_STORE), { force: true, recursive: true });
    rmSync(oldAgents, { force: true, recursive: true });
  }

  // Restore into a completely fresh, separate root directory.
  const root = temp("restored-root");
  const newAgents = join(root, "agents");
  const to = {
    agentsRepo: newAgents,
    archive: join(root, "machine", "archive"),
    data: join(root, "data"),
    state: join(root, "state"),
  };
  await restore(exportDir, to);

  const expectedStateNote = join(
    to.state,
    "desk",
    "agents",
    "assignments",
    "asg_state_0001",
    "NOTES.md"
  );
  const expectedExtNote = join(
    newAgents,
    "assignments",
    "asg_ext_0001",
    "NOTES.md"
  );
  expect(readFileSync(expectedStateNote, "utf8")).toBe(
    "State-internal assignment notes"
  );
  expect(readFileSync(expectedExtNote, "utf8")).toBe(
    "External agentsRepo assignment notes"
  );

  // Verify desk.sqlite stored paths were rehomed to the new root (no old-root paths remain).
  const restoredDesk = new Database(join(to.state, "desk", "desk.sqlite"), {
    readonly: true,
  });
  try {
    expect(
      restoredDesk
        .query<{ id: string; notes_path: string }, []>(
          "select id, notes_path from assignment order by id"
        )
        .all()
    ).toEqual([
      { id: "asg_ext_0001", notes_path: expectedExtNote },
      { id: "asg_state_0001", notes_path: expectedStateNote },
    ]);
  } finally {
    restoredDesk.close();
  }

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
      ...JSON.parse(readFileSync(settingsPath, "utf8")),
      backup: { repository: join(root, "repo") },
    })
  );
  const nextBackup = Bun.spawnSync(
    ["bun", join(import.meta.dir, "../desk/life-entry.ts"), "backup"],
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
  const calls = readFileSync(resticLog, "utf8").trim().split("\n");
  expect(calls[0]).toBe("cat config");
  expect(calls[1]).toBe("init");
  expect(calls[2]).toContain(
    "backup --json --quiet --tag daily --tag life --host life"
  );
  expect(calls[3]).toBe("tag --add complete rehearse1234");
  rmSync(root, { force: true, recursive: true });
}, 60_000);

test("a pre-migration backup passes occupied-archive restore against a migrated archive with A -> B -> A reverts, and VACUUM INTO preserves revert order", async () => {
  const root = temp("restore-revert");
  const liveArchive = join(root, "live-archive");
  mkdirSync(liveArchive, { recursive: true });
  const legacy = new Database(join(liveArchive, "line.sqlite"));
  legacy.run(`create table messages (
    id integer not null, eventId text not null, chat text not null, chatName text,
    sender text, senderName text, fromMe integer not null, at text not null, type text not null,
    text text not null, deleted integer not null, seenAt text not null,
    unique (chat, eventId, text, deleted));
    create table files (chat text not null, eventId text not null, files text not null, unique (chat, eventId, files));
    create table copied (stream integer not null);
    create table cutover (at text not null)`);
  legacy.run(
    `insert into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
     values
       (10, '$e1', '!r', 'Ana', 'u1', 'Ana', 0, '2026-11-01T00:00:00.000Z', 'm.text', 'A', 0, '2026-11-01T00:00:01.000Z'),
       (10, '$e1', '!r', 'Ana', 'u1', 'Ana', 0, '2026-11-01T00:00:00.000Z', 'm.text', 'B', 0, '2026-11-01T00:00:02.000Z')`
  );
  legacy.run("insert into copied values (11)");
  legacy.close();

  // Stage a pre-migration backup.
  const beforeDir = join(root, "export-before");
  await stage(beforeDir, liveArchive);

  // Migrate live archive and append an A -> B -> A revert.
  expect(
    migrateMatrixArchive("line", liveArchive, join(root, "migrations"))
  ).toBe("migrated");
  const db = openBridged("line", liveArchive);
  try {
    expect(
      insertVersions(
        db,
        [],
        [
          [
            10,
            "$e1",
            "!r",
            "Ana",
            "u1",
            "Ana",
            0,
            "2026-11-01T00:00:00.000Z",
            "m.text",
            "A",
            0,
            "2026-11-01T00:00:03.000Z",
          ],
        ]
      )
    ).toBe(1);
    db.run("delete from copied");
    db.run("insert into copied values (12)");
  } finally {
    db.close();
  }

  // Restoring the pre-migration backup against the migrated live archive keeps the archive intact.
  const occupied = {
    archive: liveArchive,
    data: join(root, "occupied-data"),
    state: join(root, "occupied-state"),
  };
  expect((await restore(beforeDir, occupied)).kept).toBe(liveArchive);

  // Staging and restoring the post-migration archive preserves A -> B -> A order across VACUUM INTO.
  const afterDir = join(root, "export-after");
  await stage(afterDir, liveArchive);
  const fresh = {
    archive: join(root, "fresh-archive"),
    data: join(root, "fresh-data"),
    state: join(root, "fresh-state"),
  };
  await restore(afterDir, fresh);
  expect(
    readBridged(
      NETWORKS[0],
      new Date(0),
      fresh.archive,
      undefined,
      join(root, "no.db")
    ).map((e) => e.text)
  ).toEqual(["A"]);
  rmSync(root, { force: true, recursive: true });
});
