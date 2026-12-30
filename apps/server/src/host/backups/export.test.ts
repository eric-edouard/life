import { Database } from "bun:sqlite";
import { describe, expect, it, spyOn, test } from "bun:test";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";

import { ASK_FILES_DIR } from "../../agent-service-reads/ask-files";
import { CHAT_FILES } from "../../core/chat-file-token";
import { sha256Of } from "../../core/hash";
import {
  AGENT_SERVICE_STORE,
  CHAT_CHANGES,
  CHAT_CHANGES_WRITTEN,
  CHAT_FILTER_READINGS,
  CHAT_LEASES,
  EXPORT_UPLOADS_DIR,
  EMBEDDED_T3_BASE,
  IMESSAGE_CLI_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  PROJECT_WORK_FOLDERS,
} from "../../core/paths";
import { SECRET_DIRS, SECRETS, writeSecret } from "../../core/secret";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { MATTER_INDEX } from "../../memory/matters/matter-index";
import {
  CHAT_SEARCH,
  indexChatsOnce,
} from "../../memory/search/chat-search-index";
import { isLocked, LOCK } from "../../memory/store/memory-lock";
import { PASSAGES } from "../../memory/store/memory-paths";
import { DESCRIPTIONS } from "../../sources/photos/photos-descriptions";
import { writePassages } from "../../test-data/write-passages";
import { storeFiles } from "../../voice-server/voice-store";
import { PORTAL_JOINS } from "../bridges/portal-joins";
import { CHAT_MARKS, CHAT_READ_THROUGH } from "../messaging/chat-marks";
import { openChatChanges } from "../messaging/chat-sync";
import { DRAFT_FILES_DIR } from "../owner-requests/draft-files";
import { filesUnder, rowsIn, stage, stateInDataOf } from "./export";
import { restore } from "./restore";

const SECRET = /oauth|local\.key|\.bak$/;

test("an export holds everything with its checksum and counts, and never a secret", async () => {
  // A secret and a key in Life's state, as a real install has them: never exported. The test run's own are put back
  // after: other tests read them.
  const before = Object.values(SECRETS).map((p) =>
    existsSync(p) ? readFileSync(p, "utf-8") : undefined
  );
  writeSecret("oauth", "{}");
  writeSecret("localKey", "k");
  const leftover = `${SECRETS.localKey}.123.abcdef12.tmp`;
  writeFileSync(leftover, "interrupted");
  const created = [AGENT_SERVICE_STORE, storeFiles().file].filter(
    (path) => !existsSync(path)
  );
  let live: Database | undefined;
  try {
    const archive = mkdtempSync(join(tmpdir(), "life-archive-"));
    const db = new Database(join(archive, "whatsapp.sqlite"));
    db.run("create table messages (id text)");
    db.run("insert into messages values ('a'), ('b')");
    db.close();
    const phone = new Database(join(archive, "phone.sqlite"));
    phone.run("create table calls (id text)");
    phone.run("insert into calls values ('synthetic-call')");
    phone.close();
    mkdirSync(join(archive, "media"));
    writeFileSync(join(archive, "media", "photo.jpg"), "jpeg");

    writePassages(
      [
        {
          at: "2000-01-01T12:00:00.000Z",
          chat: "export-note",
          fromMe: true,
          id: "export-note",
          sender: "owner",
          source: "notes",
          text: "A made-up note for export",
        },
      ],
      { from: "2000-01-01", to: "2000-01-01" },
      [],
      { notes: () => [] }
    );
    expect(existsSync(PASSAGES)).toBe(true);
    indexChatsOnce([], NO_DELETIONS);
    expect(existsSync(CHAT_SEARCH)).toBe(true);
    const matterDb = new Database(MATTER_INDEX);
    matterDb.run("pragma journal_mode = wal");
    matterDb.run("create table t (id text)");
    matterDb.run("insert into t values ('matter_000000000001')");
    matterDb.close();
    writeFileSync(`${MATTER_INDEX}-wal`, "wal");
    writeFileSync(`${MATTER_INDEX}-shm`, "shm");
    mkdirSync(CHAT_FILES, { recursive: true });
    writeFileSync(join(CHAT_FILES, "made-up.jpg"), "jpeg");
    openChatChanges(CHAT_CHANGES).close();
    writeFileSync(CHAT_CHANGES_WRITTEN, "");
    writeFileSync(CHAT_LEASES, "{}");
    mkdirSync(EXPORT_UPLOADS_DIR, { recursive: true });
    writeFileSync(join(EXPORT_UPLOADS_DIR, "export-made-up.zip"), "zip");
    writeFileSync(CHAT_FILTER_READINGS, "{}");
    mkdirSync(IMESSAGE_CLI_DIR, { recursive: true });
    writeFileSync(join(IMESSAGE_CLI_DIR, "imessage-cli"), "bin");
    // Messaging's state: kept.
    for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, PORTAL_JOINS]) {
      writeFileSync(f, "{}");
    }

    for (const path of created) {
      mkdirSync(dirname(path), { recursive: true });
      const store = new Database(path);
      store.run("create table retained (id text)");
      store.close();
    }

    // A one-off project's work folder: what a project made, exported apart from the filters.
    const project = join(PROJECT_WORK_FOLDERS, "bakery-page");
    mkdirSync(join(project, "node_modules"), { recursive: true });
    writeFileSync(join(project, "PLAN.md"), "x");
    writeFileSync(join(project, "result.tmp"), "y");
    writeFileSync(join(project, "notes.sqlite"), "not a database");
    writeFileSync(join(project, ".env.local"), "KEY=made-up");
    writeFileSync(join(project, "node_modules", "pkg.js"), "z");
    mkdirSync(join(project, ".git"));
    writeFileSync(join(project, ".git", "HEAD"), "ref");
    writeFileSync(join(project, ".envrc"), "KEY=made-up");
    live = new Database(join(project, "live.sqlite"));
    live.run("pragma journal_mode = wal");
    live.run("create table t (a)");
    live.run("insert into t values (1)");
    symlinkSync(join(project, ".env.local"), join(project, "config"));

    const dir = join(mkdtempSync(join(tmpdir(), "life-export-")), "out");
    const m = await stage(dir, archive);
    // The live store, its WAL not checkpointed, comes whole.
    expect(rowsIn(join(dir, "state/projects/bakery-page/live.sqlite"))).toEqual(
      { t: 1 }
    );
    const paths = m.files.map((f) => f.path);
    // A project's files, odd names kept; never a link, its .git, its packages or a file starting .env.
    expect(paths.filter((p) => p.startsWith("state/projects/")).sort()).toEqual(
      ["PLAN.md", "live.sqlite", "notes.sqlite", "result.tmp"].map(
        (f) => `state/projects/bakery-page/${f}`
      )
    );
    expect(paths).toContain("state/agent-service/agent-service.sqlite");
    expect(paths).toContain("state/watch/voice.sqlite");
    expect(paths).toContain("archive/whatsapp.sqlite");
    expect(paths).toContain("archive/phone.sqlite");
    expect(m.counts.rows["archive/phone.sqlite"]).toEqual({ calls: 1 });
    expect(paths).toContain("archive/media/photo.jpg");
    expect(paths.some((p) => p.startsWith("data/"))).toBe(true);
    expect(paths.filter((p) => SECRET.test(p))).toEqual([]);
    expect(
      paths.some((p) => p.startsWith("state/memory/passages.sqlite"))
    ).toBe(false);
    expect(m.counts.rows["state/memory/passages.sqlite"]).toBeUndefined();
    expect(
      paths.some((p) => p.startsWith("state/memory/unit-quotes.sqlite"))
    ).toBe(false);
    // The chat search index and the matter index are rebuildable: never exported.
    expect(paths.some((p) => p.startsWith("state/chat-search.sqlite"))).toBe(
      false
    );
    expect(
      paths.some((p) => p.startsWith("state/memory/matter-index.sqlite"))
    ).toBe(false);
    expect(paths.some((p) => p.startsWith("state/chat-files/"))).toBe(false);
    // chat-sync's changes and their stamp, his chat filters' readings, open-chat leases and imessage-cli are rebuilt: never exported.
    expect(paths.some((p) => p.startsWith("state/chat-changes."))).toBe(false);
    expect(paths).not.toContain("state/chat-leases.json");
    expect(paths.some((p) => p.startsWith("state/export-uploads"))).toBe(false);
    expect(paths).not.toContain("state/chat-filter-readings.json");
    expect(paths.some((p) => p.startsWith("state/imessage-cli/"))).toBe(false);
    expect(paths).toEqual(
      expect.arrayContaining(
        [CHAT_MARKS, CHAT_READ_THROUGH, PORTAL_JOINS].map(
          (f) => `state/${basename(f)}`
        )
      )
    );
    for (const f of m.files.slice(0, 20)) {
      expect(await sha256Of(join(dir, f.path))).toBe(f.sha256);
    }
    expect(m.counts.rows["archive/whatsapp.sqlite"]).toEqual({ messages: 2 });
    expect(Object.keys(m.counts.lines).length).toBeGreaterThan(0);
    // A folder with something in it is never written into.
    await expect(stage(dir, archive)).rejects.toThrow("not empty");
  } finally {
    rmSync(leftover, { force: true });
    live?.close();
    for (const path of created) {
      rmSync(path, { force: true });
    }
    rmSync(PROJECT_WORK_FOLDERS, { force: true, recursive: true });
    for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, PORTAL_JOINS]) {
      rmSync(f, { force: true });
    }
    rmSync(CHAT_LEASES, { force: true });
    rmSync(CHAT_FILTER_READINGS, { force: true });
    rmSync(IMESSAGE_CLI_DIR, { force: true, recursive: true });
    for (const [i, p] of Object.values(SECRETS).entries()) {
      const text = before[i];
      if (text === undefined) {
        rmSync(p, { force: true });
      } else {
        writeFileSync(p, text);
      }
    }
  }
});

test("move-keeps-what-was-read: what Life already read comes back, as it was before the data; ids signed by this install's key stay out", async () => {
  const watchDir = dirname(storeFiles().file);
  const kept = [
    "exact-alerts.json",
    "matter-episodes.json",
    "matter-seen.json",
    "matter-waits.json",
    "meaning-hits.jsonl",
    "owner-step-seen.json",
    "unsent-appointment-pushes.json",
  ];
  const leftOut = ["health.json", "seen-requests-for-owner.json"];
  const before = new Map(
    [...kept, ...leftOut].map((name) => {
      const path = join(watchDir, name);
      return [path, existsSync(path) ? readFileSync(path) : undefined];
    })
  );
  mkdirSync(watchDir, { recursive: true });
  try {
    for (const path of before.keys()) {
      writeFileSync(path, "before");
    }
    const base = mkdtempSync(join(tmpdir(), "life-export-"));
    const staged = join(base, "out");
    // Read while the backup runs: its matter may not be in the data copied, so its mark must not be either.
    await stage(staged, join(base, "no-archive"), [], () => {
      for (const path of before.keys()) {
        writeFileSync(path, "during");
      }
    });
    const target = {
      archive: join(base, "new", "archive"),
      data: join(base, "new", "data"),
      state: join(base, "new", "state"),
    };
    await restore(staged, target);
    const restored = join(target.state, "watch");
    for (const name of kept) {
      expect([name, readFileSync(join(restored, name), "utf-8")]).toEqual([
        name,
        "before",
      ]);
    }
    for (const name of leftOut) {
      expect(existsSync(join(restored, name))).toBe(false);
    }
  } finally {
    for (const [path, bytes] of before) {
      if (bytes === undefined) {
        rmSync(path, { force: true });
      } else {
        writeFileSync(path, bytes);
      }
    }
  }
});

test("an export goes to any folder name, an apostrophe too; it is refused while a run holds memory's lock", async () => {
  const archive = mkdtempSync(join(tmpdir(), "life-archive-"));
  const db = new Database(join(archive, "notes.sqlite"));
  db.run("create table versions (id text)");
  db.close();
  const base = mkdtempSync(join(tmpdir(), "life-export-"));
  const m = await stage(join(base, "Sam's export"), archive);
  expect(m.counts.rows["archive/notes.sqlite"]).toEqual({ versions: 0 });
  writeFileSync(LOCK, String(process.pid));
  try {
    await expect(stage(join(base, "held"), archive)).rejects.toThrow("lock");
  } finally {
    rmSync(LOCK, { force: true });
  }
});

test("a step run under memory's lock with the data's clone (a question-case snapshot's stores) is kept as it copied them", async () => {
  const archive = mkdtempSync(join(tmpdir(), "life-archive-"));
  const dir = join(mkdtempSync(join(tmpdir(), "life-export-")), "out");
  const staged = join(dir, "state", relative(LIFE_STATE_DIR, PASSAGES));
  await stage(dir, archive, [], () => {
    expect(isLocked()).toBe(true);
    mkdirSync(dirname(staged), { recursive: true });
    const db = new Database(staged);
    db.run("create table copied_under_the_lock (id text)");
    db.close();
  });
  expect(rowsIn(staged)).toEqual({ copied_under_the_lock: 0 });
});

test("a staged file of the last staging's size and mtime keeps its hash; a changed one is hashed again", async () => {
  const archive = mkdtempSync(join(tmpdir(), "life-archive-"));
  mkdirSync(join(archive, "media"));
  writeFileSync(join(archive, "media", "same.jpg"), "jpeg");
  writeFileSync(join(archive, "media", "edited.jpg"), "jpeg");
  const base = mkdtempSync(join(tmpdir(), "life-export-"));
  const first = await stage(join(base, "1"), archive);
  writeFileSync(join(archive, "media", "edited.jpg"), "JPEG");
  const marked = first.files.map((f) => ({ ...f, sha256: `last ${f.path}` }));
  const second = await stage(join(base, "2"), archive, marked);
  const hash = (path: string) =>
    second.files.find((f) => f.path === path)?.sha256;
  expect(hash("archive/media/same.jpg")).toBe("last archive/media/same.jpg");
  expect(hash("archive/media/edited.jpg")).toBe(
    await sha256Of(join(base, "2", "archive/media/edited.jpg"))
  );
});

test("a store in Life's state that is being written, in WAL, is exported whole and counted", async () => {
  mkdirSync(join(DESCRIPTIONS, ".."), { recursive: true });
  const db = new Database(DESCRIPTIONS);
  try {
    db.run("pragma journal_mode = wal");
    db.run("create table if not exists made_up (id text)");
    db.run("delete from made_up");
    db.run("insert into made_up values ('a'), ('b'), ('c')");
    const archive = mkdtempSync(join(tmpdir(), "life-archive-"));
    const dir = join(mkdtempSync(join(tmpdir(), "life-export-")), "out");
    const m = await stage(dir, archive);
    expect(
      m.counts.rows["state/memory/photo-descriptions.sqlite"]
    ).toMatchObject({ made_up: 3 });
    expect(m.files.some((f) => f.path.endsWith("-wal"))).toBe(false);
  } finally {
    db.close();
    rmSync(DESCRIPTIONS, { force: true });
  }
});

// Verdict on PR 831: with Life's state as its data folder, the data's copy (unfiltered) kept the state's secrets. A
// Life of its own (a made-up folder, not a test run's copy) exports from one folder holding a made-up secret.
test("an export whose state is its data folder is refused before anything is staged; a state inside the data is cut out", () => {
  const root = mkdtempSync(join(tmpdir(), "life-one-root-"));
  const out = join(mkdtempSync(join(tmpdir(), "life-one-root-out-")), "export");
  writeFileSync(join(root, ".env"), "TEST_SECRET=made-up\n");
  try {
    const run = Bun.spawnSync(
      [
        "bun",
        join(import.meta.dir, "../../agent-service/life-entry.ts"),
        "export",
        out,
      ],
      {
        env: {
          ...process.env,
          LIFE_MACHINE_DIR: join(root, "machine"),
          LIFE_OWNER_DATA_DIR: root,
          LIFE_STATE_DIR: root,
          NODE_ENV: "production",
        },
      }
    );
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain("nothing was staged");
    expect(existsSync(out)).toBe(false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
  expect(stateInDataOf("/test/life", "/test/life/state")).toBe("state");
  expect(stateInDataOf("/test/life", "/test/life/..state")).toBe("..state");
  expect(stateInDataOf("/test/life", "/test/state")).toBeNull();
});

const spillPages = `begin immediate;
  update t set value = randomblob(500)`;
const copiedChanges = async (db: Database): Promise<number | undefined> => {
  const fs = await import("node:fs");
  const copy = fs.cpSync;
  const spy = spyOn(fs, "cpSync").mockImplementation((from, to, options) => {
    const filter = options?.filter;
    if (from !== LIFE_STATE_DIR || !filter) {
      copy(from, to, options);
      return;
    }
    copy(from, to, {
      ...options,
      filter: (file, dest) => {
        const keep = filter(file, dest);
        if (keep && file === db.filename && !db.inTransaction) {
          db.run(spillPages);
        }
        return keep;
      },
    });
    db.run("rollback");
  });
  try {
    const dir = join(await mkdtemp(join(tmpdir(), "life-export-")), "out");
    await stage(dir, await mkdtemp(join(tmpdir(), "life-archive-")));
    using restored = new Database(join(dir, "state/projects/rollback/store"), {
      readonly: true,
    });
    return restored
      .query<{ n: number }, []>(
        "select count(*) as n from t where value != zeroblob(500)"
      )
      .get()?.n;
  } finally {
    spy.mockRestore();
  }
};

const rollbackFixture = (project: string): Database => {
  mkdirSync(project, { recursive: true });
  const db = new Database(join(project, "store"));
  db.run(`pragma journal_mode=delete; pragma cache_size=5; pragma cache_spill=on;
    create table t (value blob);
    with recursive n(x) as (values(1) union all select x+1 from n where x<5000)
      insert into t select zeroblob(500) from n;`);
  return db;
};

describe("project snapshots", () => {
  it("restore-project-exclusive: rollback after the state copy never publishes uncommitted pages", async () => {
    const project = join(PROJECT_WORK_FOLDERS, "rollback");
    using db = rollbackFixture(project);
    try {
      expect(await copiedChanges(db)).toBe(0);
      db.run(spillPages);
      expect(await copiedChanges(db)).toBe(0);
      db.run("begin immediate; update t set value = x'01' where rowid = 1");
      expect((await readFile(`${db.filename}-journal`)).readBigUInt64BE()).toBe(
        0n
      );
      expect(await copiedChanges(db)).toBe(0);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});

const conflictingStore = async (project: string): Promise<Database> => {
  const conflict = new Database(join(project, "conflict.db"));
  conflict.run("pragma journal_mode = wal");
  conflict.run("create table t (a)");
  await writeFile(join(project, "conflict.db-journal"), "metadata");
  return conflict;
};

const rollbackStore = async (project: string): Promise<void> => {
  // A rollback-mode store as a project's app leaves it: its journal beside it, never beside the copy (a hot one would be
  // rolled onto it at its first open).
  const store = new Database(join(project, "shop.sqlite"));
  store.run("create table t (a)");
  store.run("insert into t values (1)");
  store.close();
  await writeFile(join(project, "shop.sqlite-journal"), "");
};

const journalFixtures = async (project: string): Promise<void> => {
  // A table named with a quote is counted, never a stopped export.
  const quoted = new Database(join(project, "quoted.sqlite"));
  quoted.run('create table "say ""hi""" (a)');
  quoted.close();
  await writeFile(join(project, "quoted.sqlite-journal"), "");
  await writeFile(join(project, "broken.db-journal"), "");
  await writeFile(
    join(project, "unreadable"),
    readFileSync(join(project, "quoted.sqlite"))
  );
  await writeFile(join(project, "unreadable-journal"), "metadata", { mode: 0 });
};

test("a project's store mid-write comes whole, without its rollback journal; a file that won't copy is left out and named", async () => {
  const project = join(PROJECT_WORK_FOLDERS, "bakery-page");
  mkdirSync(project, { recursive: true });
  await rollbackStore(project);
  // A folder named like a side file is a project's own, and comes whole.
  mkdirSync(join(PROJECT_WORK_FOLDERS, "travel-journal"));
  await writeFile(join(PROJECT_WORK_FOLDERS, "travel-journal", "PLAN.md"), "x");
  await writeFile(join(project, "broken.db"), "SQLite format 3\0 then nothing");
  await journalFixtures(project);
  // Named like a side file with no store beside it: the project's own file, kept.
  await writeFile(join(project, "notes-journal"), "x");
  // Beside a plain file of its base name (not a store): still the project's own, kept.
  await writeFile(join(project, "draft"), "plain text");
  await writeFile(join(project, "draft-journal"), "plain text");
  const conflict = await conflictingStore(project);
  const server = createServer().listen(join(project, "app.sock"));
  await once(server, "listening");
  try {
    const dir = join(mkdtempSync(join(tmpdir(), "life-export-")), "out");
    const m = await stage(dir, mkdtempSync(join(tmpdir(), "life-archive-")));
    const paths = m.files.map((f) => f.path);
    expect(paths).toContain("state/projects/bakery-page/shop.sqlite");
    expect(paths).toContain("state/projects/travel-journal/PLAN.md");
    expect(paths).toContain("state/projects/bakery-page/notes-journal");
    expect(paths).toContain("state/projects/bakery-page/draft-journal");
    expect(m.counts.rows["state/projects/bakery-page/quoted.sqlite"]).toEqual({
      'say "hi"': 0,
    });
    expect(paths).not.toContain(
      "state/projects/bakery-page/shop.sqlite-journal"
    );
    expect(m.counts.rows["state/projects/bakery-page/shop.sqlite"]).toEqual({
      t: 1,
    });
    expect(paths).toContain("state/projects/bakery-page/conflict.db-journal");
    expect(paths).not.toContain("state/projects/bakery-page/conflict.db");
    expect(m.projectFilesLeftOut.sort()).toEqual([
      "state/projects/bakery-page/app.sock",
      "state/projects/bakery-page/broken.db",
      "state/projects/bakery-page/conflict.db",
      "state/projects/bakery-page/unreadable",
      "state/projects/bakery-page/unreadable-journal",
    ]);
  } finally {
    conflict.close();
    server.close();
    rmSync(PROJECT_WORK_FOLDERS, { force: true, recursive: true });
    rmSync(CHAT_LEASES, { force: true });
    rmSync(CHAT_FILTER_READINGS, { force: true });
    rmSync(IMESSAGE_CLI_DIR, { force: true, recursive: true });
  }
});

const makeOpaqueSqliteBytes = (): Buffer => {
  const walPageHigh = 16;
  const walVersion = 2;
  const opaquePad = 64;
  const opaqueByte = 255;
  return Buffer.concat([
    Buffer.from("SQLite format 3\0"),
    Buffer.from([walPageHigh, 0, walVersion, walVersion]),
    Buffer.alloc(opaquePad, opaqueByte),
  ]);
};

const writeOpaqueArchive = async (opaqueSqlite: Buffer): Promise<string> => {
  const archive = await mkdtemp(join(tmpdir(), "life-archive-opaque-"));
  const whatsapp = new Database(join(archive, "whatsapp.sqlite"));
  whatsapp.run("create table messages (id text)");
  whatsapp.run("insert into messages values ('m1')");
  whatsapp.close();
  await mkdir(join(archive, "media"), { recursive: true });
  await writeFile(join(archive, "media", "attachment.sqlite"), opaqueSqlite);
  return archive;
};

const makeWalkDirWithTransientFile = async (): Promise<string> => {
  const walkDir = await mkdtemp(join(tmpdir(), "life-walk-"));
  await writeFile(join(walkDir, "kept.txt"), "ok");
  return walkDir;
};

const opaqueSqliteFixture = async (): Promise<{
  archive: string;
  dataExtra: string;
  dataExtraDir: string;
  opaqueSqlite: Buffer;
  staged: string;
  target: { archive: string; data: string; state: string };
  targetRoot: string;
  walkDir: string;
}> => {
  const opaqueSqlite = makeOpaqueSqliteBytes();
  const dataExtraDir = join(OWNER_DATA_DIR, "docs", "third-party-profile");
  const dataExtra = join(dataExtraDir, "ukm_db");
  await mkdir(dataExtraDir, { recursive: true });
  await writeFile(dataExtra, opaqueSqlite);
  const [archive, walkDir, stagedBase, targetRoot] = await Promise.all([
    writeOpaqueArchive(opaqueSqlite),
    makeWalkDirWithTransientFile(),
    mkdtemp(join(tmpdir(), "life-export-opaque-")),
    mkdtemp(join(tmpdir(), "life-restore-opaque-")),
  ]);
  const target = {
    archive: join(targetRoot, "archive"),
    data: join(targetRoot, "data"),
    state: join(targetRoot, "state"),
  };
  return {
    archive,
    dataExtra,
    dataExtraDir,
    opaqueSqlite,
    staged: join(stagedBase, "out"),
    target,
    targetRoot,
    walkDir,
  };
};

// Regression case: backup-attached-sqlite
test("backup-attached-sqlite: a database the owner attached never stops a backup: whole, it is kept as it is; half uploaded, left out", async () => {
  const bytes = makeOpaqueSqliteBytes();
  const whole = join(ASK_FILES_DIR, "a".repeat(64));
  const half = join(ASK_FILES_DIR, "made-up.part");
  // A draft's file keeps the name he gave it, even one Life's own leftovers have.
  const drafts = ["shop.db", "film.part", "notes.bak"].map((name) =>
    join(DRAFT_FILES_DIR, "made-up", name)
  );
  await mkdir(ASK_FILES_DIR, { recursive: true });
  await mkdir(join(DRAFT_FILES_DIR, "made-up"), { recursive: true });
  try {
    await Promise.all([whole, half, ...drafts].map((f) => writeFile(f, bytes)));
    const [out, archive] = await Promise.all([
      mkdtemp(join(tmpdir(), "life-export-")),
      writeOpaqueArchive(bytes),
    ]);
    const m = await stage(join(out, "out"), archive);
    const hashOf = (file: string) =>
      m.files.find((f) => f.path.endsWith(`/${basename(file)}`))?.sha256;
    expect(hashOf(whole)).toBe(await sha256Of(whole));
    const hash = await sha256Of(whole);
    expect(drafts.map(hashOf)).toEqual(drafts.map(() => hash));
    expect(hashOf(half)).toBeUndefined();
  } finally {
    rmSync(whole, { force: true });
    rmSync(half, { force: true });
    rmSync(join(DRAFT_FILES_DIR, "made-up"), { force: true, recursive: true });
  }
});

// Regression case: backup-inventory-non-store-sqlite
describe("backup-inventory-non-store-sqlite", () => {
  it("opaque SQLite files in data/ and archive/media/ stay hash-verified and restorable without breaking staging, and filesUnder skips missing entries", async (): Promise<void> => {
    const f = await opaqueSqliteFixture();
    const relData = "data/docs/third-party-profile/ukm_db";
    const relMedia = "archive/media/attachment.sqlite";
    try {
      expect(
        filesUnder(f.walkDir, (): string[] => ["kept.txt", "vanished.lock"])
      ).toStrictEqual(["kept.txt"]);
      const [m, expectedHash] = await Promise.all([
        stage(f.staged, f.archive),
        sha256Of(f.dataExtra),
      ]);
      const hashOf = (p: string): string | undefined =>
        m.files.find((entry: { path: string }): boolean => entry.path === p)
          ?.sha256;
      expect({
        dataHash: hashOf(relData),
        dataRows: m.counts.rows[relData],
        mediaHash: hashOf(relMedia),
        mediaRows: m.counts.rows[relMedia],
        whatsappRows: m.counts.rows["archive/whatsapp.sqlite"],
      }).toStrictEqual({
        dataHash: expectedHash,
        dataRows: undefined,
        mediaHash: expectedHash,
        mediaRows: undefined,
        whatsappRows: { messages: 1 },
      });
      await restore(f.staged, f.target);
      const [restoredData, restoredMedia] = await Promise.all([
        readFile(join(f.target.data, "docs", "third-party-profile", "ukm_db")),
        readFile(join(f.target.archive, "media", "attachment.sqlite")),
      ]);
      expect([
        restoredData.equals(f.opaqueSqlite),
        restoredMedia.equals(f.opaqueSqlite),
      ]).toStrictEqual([true, true]);
    } finally {
      await Promise.all([
        rm(f.dataExtraDir, { force: true, recursive: true }),
        rm(f.archive, { force: true, recursive: true }),
        rm(f.walkDir, { force: true, recursive: true }),
        rm(dirname(f.staged), { force: true, recursive: true }),
        rm(f.targetRoot, { force: true, recursive: true }),
      ]);
    }
  });
});

/** Every entry under `dir`: no link, and none of `canary`'s bytes in any file or path. */
const holdsCanary = (dir: string, canary: string): string[] =>
  readdirSync(dir, { encoding: "utf8", recursive: true }).filter((p) => {
    const at = join(dir, p);
    const f = lstatSync(at);
    return (
      f.isSymbolicLink() ||
      p.includes(canary) ||
      (f.isFile() && readFileSync(at).includes(canary))
    );
  });

test("an export never holds the embedded T3 server's folder, nor what a link in Life's state points to", async () => {
  const canary = "CANARY-made-up-t3-secret-7f3a";
  const outside = mkdtempSync(join(tmpdir(), "life-canary-"));
  const secret = join(outside, `auth-${canary}.json`);
  writeFileSync(secret, `{"token":"${canary}"}`);
  const linked = join(LIFE_STATE_DIR, "agent-service", "agents", "agt_madeup");
  try {
    mkdirSync(join(EMBEDDED_T3_BASE, "userdata"), { recursive: true });
    writeFileSync(
      join(EMBEDDED_T3_BASE, "userdata", "settings.json"),
      `{"key":"${canary}"}`
    );
    mkdirSync(join(EMBEDDED_T3_BASE, "codex"), { recursive: true });
    symlinkSync(secret, join(EMBEDDED_T3_BASE, "codex", "auth.json"));
    mkdirSync(join(EMBEDDED_T3_BASE, "userdata", "journal"), {
      recursive: true,
    });
    writeFileSync(
      join(EMBEDDED_T3_BASE, "userdata", "journal", "turn.jsonl"),
      `{"said":"${canary}"}\n`
    );
    // A link elsewhere in Life's state is never followed either.
    mkdirSync(linked, { recursive: true });
    symlinkSync(secret, join(linked, "auth.json"));
    symlinkSync(outside, join(linked, "linked-folder"));

    const dir = join(mkdtempSync(join(tmpdir(), "life-export-")), "out");
    const m = await stage(dir, mkdtempSync(join(tmpdir(), "life-archive-")));
    expect(holdsCanary(dir, canary)).toEqual([]);
    expect(m.files.filter((f) => f.path.includes("agent-service/t3"))).toEqual(
      []
    );
    expect(existsSync(join(dir, "state", "agent-service", "t3"))).toBe(false);
    const manifest = readFileSync(join(dir, "manifest.json"), "utf-8");
    expect(manifest).not.toContain(outside);
    expect(manifest).not.toContain("auth.json");
    // Named, never copied.
    expect(m.leftOut.embeddedT3).toContain("state/agent-service/t3");
  } finally {
    rmSync(EMBEDDED_T3_BASE, { force: true, recursive: true });
    rmSync(linked, { force: true, recursive: true });
    rmSync(outside, { force: true, recursive: true });
  }
});

test("relative directory symlinks in data/ stay verbatim and restore cleanly on a fresh machine", async () => {
  const fixtureRoot = join(OWNER_DATA_DIR, "docs", "symlink-restore-fixture");
  const coreFrontend = join(fixtureRoot, "core", "frontend");
  const runtimeDir = join(fixtureRoot, "runtime");
  const stagedBase = mkdtempSync(join(tmpdir(), "life-export-symlink-"));
  const archive = mkdtempSync(join(tmpdir(), "life-archive-symlink-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "life-restore-symlink-"));
  const staged = join(stagedBase, "out");
  try {
    mkdirSync(coreFrontend, { recursive: true });
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(join(coreFrontend, "fbank.h"), "// header\n");
    symlinkSync("../core/frontend", join(runtimeDir, "frontend"));

    const m = await stage(staged, archive);
    const paths = m.files.map((f) => f.path);
    expect(paths).toContain(
      "data/docs/symlink-restore-fixture/core/frontend/fbank.h"
    );
    expect(paths).not.toContain(
      "data/docs/symlink-restore-fixture/runtime/frontend/fbank.h"
    );

    // Simulate restoring onto a brand-new machine where the source fixture does not exist.
    rmSync(fixtureRoot, { force: true, recursive: true });
    const target = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    await restore(staged, target);
    expect(
      readFileSync(
        join(
          target.data,
          "docs",
          "symlink-restore-fixture",
          "core",
          "frontend",
          "fbank.h"
        ),
        "utf8"
      )
    ).toBe("// header\n");
  } finally {
    rmSync(fixtureRoot, { force: true, recursive: true });
    rmSync(stagedBase, { force: true, recursive: true });
    rmSync(archive, { force: true, recursive: true });
    rmSync(targetRoot, { force: true, recursive: true });
  }
});

test("export and restore both exclude plugin chat and activity credentials", async () => {
  const staged = mkdtempSync(join(tmpdir(), "life-plugin-chat-export-"));
  const archive = mkdtempSync(join(tmpdir(), "life-plugin-chat-archive-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "life-plugin-chat-restore-"));
  const pluginChatDir = join(LIFE_STATE_DIR, "plugin-chat");
  const activityDir = join(LIFE_STATE_DIR, "activity-bindings");
  mkdirSync(activityDir, { recursive: true });
  const activityFile = join(activityDir, "synthetic");
  writeFileSync(activityFile, "synthetic");
  const sessionsDir = join(pluginChatDir, "sessions");
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(
    join(pluginChatDir, "auth.json"),
    JSON.stringify({ "plugin-chat": { type: "api_key", key: "synthetic-key" } })
  );
  writeFileSync(join(sessionsDir, "s1.jsonl"), '{"text":"madeupword"}\n');
  writeFileSync(join(pluginChatDir, "chat.json"), '{"threadId":"t1"}');
  try {
    const m = await stage(staged, archive);
    expect(m.files.some((f) => f.path.startsWith("state/plugin-chat/"))).toBe(
      false
    );
    expect(existsSync(join(staged, "state", "plugin-chat"))).toBe(false);

    expect(existsSync(join(staged, "state", "activity-bindings"))).toBe(false);
    const oldBinding = join(staged, "state", "activity-bindings", "synthetic");
    mkdirSync(join(staged, "state", "activity-bindings"), { recursive: true });
    writeFileSync(oldBinding, "stale");
    // Even if an older Format-1 export contained either directory, restore must never copy it.
    const legacyDir = join(staged, "state", "plugin-chat", "sessions");
    mkdirSync(legacyDir, { recursive: true });
    const legacyAuth = join(staged, "state", "plugin-chat", "auth.json");
    const legacySession = join(legacyDir, "s1.jsonl");
    writeFileSync(legacyAuth, '{"key":"old"}');
    writeFileSync(legacySession, '{"text":"old"}\n');
    const manifestPath = join(staged, "manifest.json");
    const manifest = {
      ...m,
      files: [...m.files],
    };
    const { sha256Of } = await import("../../core/hash");
    for (const [rel, abs] of [
      ["state/activity-bindings/synthetic", oldBinding],
      ["state/plugin-chat/auth.json", legacyAuth],
      ["state/plugin-chat/sessions/s1.jsonl", legacySession],
    ] as const) {
      manifest.files.push({
        mtime: Date.now(),
        path: rel,
        sha256: await sha256Of(abs),
        size: readFileSync(abs).length,
      });
    }
    writeFileSync(manifestPath, JSON.stringify(manifest));

    const target = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    await restore(staged, target);
    expect(existsSync(join(target.state, "activity-bindings"))).toBe(false);
    expect(existsSync(join(target.state, "plugin-chat"))).toBe(false);
  } finally {
    rmSync(activityFile, { force: true });
    rmSync(pluginChatDir, { force: true, recursive: true });
    rmSync(staged, { force: true, recursive: true });
    rmSync(archive, { force: true, recursive: true });
    rmSync(targetRoot, { force: true, recursive: true });
  }
});

test("retained browser profiles (registry and cookies) are excluded from backups and never restored", async () => {
  const archive = mkdtempSync(join(tmpdir(), "life-archive-"));
  const staged = mkdtempSync(join(tmpdir(), "life-staged-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "life-restore-"));
  const profilesDir = SECRET_DIRS.browserProfiles;
  const profileCookieDir = join(
    profilesDir,
    "prof_0123456789abcdef01234567",
    "Default"
  );
  const registryFile = join(profilesDir, "registry.json");
  const cookieFile = join(profileCookieDir, "Cookies");
  mkdirSync(profileCookieDir, { recursive: true });
  writeFileSync(registryFile, JSON.stringify({ profiles: [], version: 1 }));
  writeFileSync(cookieFile, "synthetic-session-cookie");
  try {
    const m = await stage(staged, archive);
    expect(
      m.files.some((f) => f.path.startsWith("state/browser-profiles/"))
    ).toBe(false);
    expect(existsSync(join(staged, "state", "browser-profiles"))).toBe(false);

    // Even if a crafted or older export contained browser-profiles, restore must refuse to copy them.
    const injectedDir = join(
      staged,
      "state",
      "browser-profiles",
      "prof_0123456789abcdef01234567",
      "Default"
    );
    mkdirSync(injectedDir, { recursive: true });
    const injectedCookie = join(injectedDir, "Cookies");
    writeFileSync(injectedCookie, "old-cookie");
    const manifest = {
      ...m,
      files: [
        ...m.files,
        {
          mtime: Date.now(),
          path: "state/browser-profiles/prof_0123456789abcdef01234567/Default/Cookies",
          sha256: await sha256Of(injectedCookie),
          size: readFileSync(injectedCookie).length,
        },
      ],
    };
    writeFileSync(join(staged, "manifest.json"), JSON.stringify(manifest));

    const target = {
      archive: join(targetRoot, "archive"),
      data: join(targetRoot, "data"),
      state: join(targetRoot, "state"),
    };
    await restore(staged, target);
    expect(existsSync(join(target.state, "browser-profiles"))).toBe(false);
  } finally {
    rmSync(profilesDir, { force: true, recursive: true });
    rmSync(staged, { force: true, recursive: true });
    rmSync(archive, { force: true, recursive: true });
    rmSync(targetRoot, { force: true, recursive: true });
  }
});
