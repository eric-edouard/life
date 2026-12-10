import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeWhole } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { releasePath, takeOwned } from "../../core/lock";
import { MatterEvent } from "../../records/matter-event";
import { NO_DELETIONS } from "../corrections/deletions";
import { projectMatterLog } from "./matter-events";
import {
  readDueWatchesIndexed,
  readMatterByIdIndexed,
  readMatterByKeyIndexed,
  readMattersSinceIndexed,
  readMatterWithEventsIndexed,
  readMergedInto,
  readOpenMattersIndexed,
} from "./matter-index-reads";
import { indexFileOf } from "./matter-index";
import { INDEX_VERSION } from "./matter-index-schema";
import { appendMatterEvent } from "./matter-writer";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-index-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  const index = indexFileOf(file);
  const open = (
    id: string,
    at = "2026-12-01T09:00:00Z",
    matterKey?: string,
    primaryRef = `msg:whatsapp|${id}`
  ) =>
    appendMatterEvent(
      {
        at,
        by: "owner",
        goal: `Goal of ${id}`,
        kind: "opened",
        matterId: id,
        ...(matterKey && { matterKey }),
        origin: "ask",
        people: [],
        primary: { at, ref: primaryRef },
        projects: [],
      },
      { d: NO_DELETIONS, file }
    );
  const owner = (draft: object) =>
    appendMatterEvent(
      { at: "2026-12-02T09:00:00Z", by: "owner", ...draft } as Parameters<
        typeof appendMatterEvent
      >[0],
      { d: NO_DELETIONS, file }
    );
  const read = (d = NO_DELETIONS) => readOpenMattersIndexed(d, file, index);
  const queryDb = <T>(fn: (db: Database) => T): T => {
    const db = new Database(index, { readonly: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  const storedOffset = () =>
    queryDb(
      (db) =>
        db
          .query<{ offset: number }, [string]>(
            "select offset from projection_cursors where path = ?"
          )
          .get(file)?.offset ?? 0
    );
  /** Log lines parsed while `run` reads: the index parses only what was appended since its last read. */
  const parsesDuring = <T>(run: () => T) => {
    const parse = spyOn(MatterEvent, "parse");
    try {
      const out = run();
      return { out, parses: parse.mock.calls.length };
    } finally {
      parse.mockRestore();
    }
  };
  const storedRow = (id: string) =>
    queryDb((db) =>
      db
        .query<
          {
            accepted_json: string;
            holds_json: string;
            id: string;
            matter_json: string;
            merged_into: string | null;
            position: number;
            primary_ref: string;
            latest_ref_at: number | null;
            status: string;
          },
          [string]
        >("select * from matters where id = ?")
        .get(id)
    );
  return {
    dir,
    file,
    index,
    open,
    owner,
    parsesDuring,
    queryDb,
    read,
    storedOffset,
    storedRow,
  };
}
const A = "matter_00000000001a";
const B = "matter_00000000001b";
const C = "matter_00000000001c";
test("matter-index-incremental & matter-append-reads-index-not-log: each write folds only its own lines, and reads as the whole log does", () => {
  const s = setup();
  s.open(A);
  expect(s.read().map((m) => m.id)).toEqual([A]);
  const firstEnd = s.storedOffset();
  // The writer validates on the index rows and grows the index by its own line: three parses per write (its draft, the
  // append's check, the grow), never an earlier line of the log.
  const writes = s.parsesDuring(() => {
    s.open(B);
    s.owner({ action: "take", kind: "control", matterId: A });
  });
  expect(writes.parses).toBe(6);
  const { out: read, parses } = s.parsesDuring(() => s.read());
  expect(parses).toBe(0);
  expect(read.map((m) => [m.id, m.control])).toEqual([
    [A, "owner"],
    [B, "life"],
  ]);
  expect(s.storedOffset()).toBeGreaterThan(firstEnd);
});
test("matter-index-open-only: closed matters stay indexed by status; a reopen folds incrementally", () => {
  const s = setup();
  s.open(A);
  s.open(B);
  s.open(C);
  s.owner({ ending: "done", kind: "closed", matterId: A, refs: [] });
  expect(
    s
      .read()
      .map((m) => m.id)
      .sort()
  ).toEqual([B, C]);
  expect(s.storedRow(A)?.status).toBe("closed");
  expect(s.storedRow(B)?.status).toBe("open");
  expect(s.storedRow(C)?.status).toBe("open");
  expect(
    (
      JSON.parse(s.storedRow(A)?.holds_json ?? "[]") as [string, unknown][]
    ).some(([k]) => k.startsWith(A))
  ).toBe(true);
  expect(
    JSON.parse(s.storedRow(A)?.accepted_json ?? "[]") as string[]
  ).toHaveLength(2);
  expect(JSON.parse(s.storedRow(A)?.matter_json ?? "{}").revision).toBe(2);
  s.owner({ ending: "done", kind: "closed", matterId: C, refs: [] });
  expect(s.read().map((m) => m.id)).toEqual([B]);
  expect(s.storedRow(C)?.status).toBe("closed");
  // A reopen line for A folds incrementally (only it is parsed), moving A back to status='open' while keeping C closed.
  const reopenWrite = s.parsesDuring(() =>
    s.owner({ kind: "reopened", matterId: A, refs: [] })
  );
  expect(reopenWrite.parses).toBe(3);
  const reopened = s.parsesDuring(() => s.read());
  expect(reopened.parses).toBe(0);
  expect(reopened.out.map((m) => m.id).sort()).toEqual([A, B]);
  expect(s.storedRow(A)?.status).toBe("open");
  expect(s.storedRow(C)?.status).toBe("closed");
  expect(readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)).toMatchObject(
    { lifecycle: "open" }
  );
});
test("matter-by-id-never-folds: readMatterByIdIndexed answers closed and missing matters from SQLite without folding the log", () => {
  const s = setup();
  s.open(A);
  s.open(B);
  s.owner({ ending: "dropped", kind: "closed", matterId: A, refs: [] });
  s.owner({ ending: "done", kind: "closed", matterId: B, refs: [] });
  // Build the index; then by-id reads parse no log line at all.
  expect(s.read()).toEqual([]);
  const byId = s.parsesDuring(() => [
    readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index),
    readMatterByIdIndexed(C, NO_DELETIONS, s.file, s.index),
  ]);
  expect(byId.parses).toBe(0);
  expect(byId.out[0]).toMatchObject({
    closed: { ending: "dropped" },
    lifecycle: "closed",
  });
  expect(byId.out[1]).toBeUndefined();
});
test("matter-index-unavailable-log: absent, empty and truncated logs differ from a missing matter", () => {
  const s = setup();
  const read = (id = A) =>
    readMatterByIdIndexed(id, NO_DELETIONS, s.file, s.index);
  expect(read()).toBeNull();
  s.open(A);
  expect(read()).toMatchObject({ id: A });
  expect(read(B)).toBeUndefined();
  writeFileSync(s.file, "");
  expect(read()).toBeNull();
  // Nonempty log with no complete opening: the index cannot establish an absent matter either.
  writeFileSync(s.file, '{"at":"2026-12-01');
  expect(read()).toBeNull();
  rmSync(s.file);
  expect(read()).toBeNull();
});
test("matter-index-merge-map: readMergedInto follows merge chains from indexed merged rows", () => {
  const s = setup();
  s.open(A);
  s.open(B);
  s.open(C);
  s.owner({ into: B, kind: "merged_into", matterId: A });
  s.owner({ into: C, kind: "merged_into", matterId: B });
  expect(s.read().map((m) => m.id)).toEqual([C]);
  expect(s.storedRow(A)?.status).toBe("merged");
  expect(s.storedRow(A)?.merged_into).toBe(B);
  expect(s.storedRow(B)?.status).toBe("merged");
  expect(s.storedRow(B)?.merged_into).toBe(C);
  const merged = readMergedInto(NO_DELETIONS, s.file, s.index);
  expect(merged(A)).toBe(C);
  expect(merged(B)).toBe(C);
  expect(merged(C)).toBe(C);
  expect(merged("matter_000000000099")).toBe("matter_000000000099");
  expect(merged(undefined)).toBeUndefined();
});
test("matter-index-by-key: readMatterByKeyIndexed matches primary.ref only on open/closing matters in deterministic order", () => {
  const s = setup();
  s.open(A, "2026-12-01T09:00:00Z", "deposit-refund", "msg:whatsapp|shared");
  s.open(C, "2026-12-02T09:00:00Z", "later-key", "msg:whatsapp|shared");
  s.open(B, "2026-12-01T09:00:00Z", "closed-key");
  s.owner({ ending: "done", kind: "closed", matterId: B, refs: [] });
  expect(
    readMatterByKeyIndexed("msg:whatsapp|shared", NO_DELETIONS, s.file, s.index)
      ?.id
  ).toBe(A);
  expect(
    readMatterByKeyIndexed("deposit-refund", NO_DELETIONS, s.file, s.index)
  ).toBeUndefined();
  expect(
    readMatterByKeyIndexed(`msg:whatsapp|${B}`, NO_DELETIONS, s.file, s.index)
  ).toBeUndefined();
});
test("matter-index-accepted-events: incremental folding retains accepted event ids and revision, excluding refused", () => {
  const s = setup();
  const opened = s.open(A);
  const snoozed = s.owner({
    action: "snooze",
    kind: "control",
    matterId: A,
    until: "2026-12-06T09:00:00Z",
  });
  if (
    !("event" in opened && opened.event && "event" in snoozed && snoozed.event)
  ) {
    throw new Error("expected written events");
  }
  // Append a raw refused event (model snooze overriding owner's snooze hold) directly to the log.
  appendFileSync(
    s.file,
    `${JSON.stringify({
      action: "snooze",
      at: "2026-12-03T09:00:00Z",
      by: "model",
      id: "mev_0000000000ff",
      kind: "control",
      matterId: A,
      until: "2026-12-20T09:00:00Z",
    })}\n`
  );
  s.read();
  const res = JSON.parse(s.storedRow(A)?.accepted_json ?? "[]");
  expect(res.map((e: { id: string }) => e.id)).toEqual([
    opened.event.id,
    snoozed.event.id,
  ]);
  expect(
    readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)?.revision
  ).toBe(2);
  // Closing A keeps its accepted event ids and folded revision for later incremental reads.
  const closed = s.owner({
    ending: "done",
    kind: "closed",
    matterId: A,
    refs: [],
  });
  if (!("event" in closed && closed.event)) {
    throw new Error("expected closed event");
  }
  expect(
    readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)?.revision
  ).toBe(3);
  expect(
    JSON.parse(s.storedRow(A)?.accepted_json ?? "[]").map(
      (e: { id: string }) => e.id
    )
  ).toEqual([opened.event.id, snoozed.event.id, closed.event.id]);
  expect(
    readMatterByIdIndexed(C, NO_DELETIONS, s.file, s.index)
  ).toBeUndefined();
});
test("matter-index-deletions: a matter-touching deletion rebuilds; an unrelated deletion does not", () => {
  const s = setup();
  s.open(A);
  s.open(B);
  expect(s.read()).toHaveLength(2);
  // An unrelated deletion must NOT rebuild: no log line is parsed again.
  const unrelated = { ...NO_DELETIONS, refs: new Set(["obs_unrelated_999"]) };
  const kept = s.parsesDuring(() => s.read(unrelated));
  expect(kept.parses).toBe(0);
  expect(kept.out).toHaveLength(2);
  // A deletion touching A's primary ref rebuilds without A.
  const d = { ...NO_DELETIONS, refs: new Set([`msg:whatsapp|${A}`]) };
  expect(s.read(d).map((m) => m.id)).toEqual([B]);
  expect(s.read(d)).toEqual(projectMatterLog(d, undefined, s.file).matters);
});
test("matter-index-recovers: a missing, corrupt or other-version index, or replaced/shrunk log folds whole again", () => {
  const s = setup();
  s.open(A);
  s.owner({ ending: "done", kind: "closed", matterId: A, refs: [] });
  s.read();
  writeFileSync(s.index, "{not sqlite");
  expect(readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)).toMatchObject(
    { lifecycle: "closed" }
  );
  const db = new Database(s.index);
  db.run("pragma user_version = 0");
  db.close();
  expect(readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)).toMatchObject(
    { lifecycle: "closed" }
  );
  rmSync(s.index);
  expect(readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)).toMatchObject(
    { lifecycle: "closed" }
  );
  // A replaced log (`writeWhole`, a migration or a restore) with another matter.
  s.open(B);
  const lines = readFileSync(s.file, "utf8").split("\n");
  writeWhole(s.file, `${lines[2]}\n`);
  expect(s.read().map((m) => m.id)).toEqual([B]);
  expect(s.storedRow(A)).toBeNull();
  // A torn last line waits for its newline.
  appendFileSync(s.file, '{"half');
  expect(s.read().map((m) => m.id)).toEqual([B]);
  // Corrupt page after init (valid page-1 header and user_version, garbled table pages past page 1): rebuilds.
  const checkpoint = new Database(s.index);
  checkpoint.run("pragma wal_checkpoint(truncate)");
  checkpoint.close();
  const dbBytes = readFileSync(s.index);
  expect(dbBytes.length).toBeGreaterThan(4096);
  dbBytes.fill(0xff, 4096);
  writeFileSync(s.index, dbBytes);
  expect(readMatterByIdIndexed(B, NO_DELETIONS, s.file, s.index)).toMatchObject(
    { id: B, lifecycle: "open" }
  );
  // Version bump with a new column (older schema missing `latest_ref_at` and lower user_version): drops, recreates, rebuilds.
  const oldSchema = new Database(s.index);
  oldSchema.run("drop table matters");
  oldSchema.run("create table matters (id text primary key, status text)");
  oldSchema.run("pragma user_version = 4");
  oldSchema.close();
  expect(
    readMatterByIdIndexed(B, NO_DELETIONS, s.file, s.index)?.revision
  ).toBe(1);
  // Schema error even when user_version matches (e.g. missing table): rebuilds in place under BEGIN IMMEDIATE.
  const missingTable = new Database(s.index);
  missingTable.run("drop table matters");
  missingTable.close();
  expect(
    readMatterByIdIndexed(B, NO_DELETIONS, s.file, s.index)?.revision
  ).toBe(1);
  // Newer build's user_version (> INDEX_VERSION): rebuilt at ours, never refused, never a whole-log fold.
  const newer = new Database(s.index);
  newer.run("pragma user_version = 99");
  newer.close();
  expect(readMatterByIdIndexed(B, NO_DELETIONS, s.file, s.index)).toMatchObject(
    { id: B, lifecycle: "open" }
  );
  expect(
    s.queryDb(
      (q) =>
        q.query<{ user_version: number }, []>("pragma user_version").get()
          ?.user_version
    )
  ).toBe(INDEX_VERSION);
  const restoreVersion = new Database(s.index);
  restoreVersion.run("pragma user_version = 6");
  restoreVersion.close();
  // SQLITE_BUSY past timeout on grow: falls back to a full fold without throwing.
  writeWhole(s.file, `${lines[2]}\n`);
  expect(s.read().map((m) => m.id)).toEqual([B]);
  s.open(C);
  const blocker = new Database(s.index);
  blocker.run("begin immediate");
  try {
    expect(
      readOpenMattersIndexed(NO_DELETIONS, s.file, s.index, 25)
        .map((m) => m.id)
        .sort()
    ).toEqual([B, C]);
  } finally {
    blocker.run("rollback");
    blocker.close();
  }
});
test("matter-index-concurrent-grow: a missing matter during grow forces a full rebuild, and concurrent writers never drop a matter", async () => {
  const s = setup();
  s.open(A);
  s.owner({ ending: "done", kind: "closed", matterId: A, refs: [] });
  expect(s.read()).toEqual([]);
  // Simulate A missing from the index when a non-`opened` event (`reopened`) arrives: grow must force a full rebuild
  // inside its transaction instead of silently skipping A.
  const db = new Database(s.index);
  db.run("delete from matters where id = ?", [A]);
  db.close();
  // Another process's line (written past this index): the next read's grow meets a matter it lacks and rebuilds.
  appendJsonl(s.file, MatterEvent, [
    MatterEvent.parse({
      at: "2026-12-02T09:00:00Z",
      by: "owner",
      id: "mev_0000000000f1",
      kind: "reopened",
      matterId: A,
      refs: [],
    }),
  ]);
  expect(s.read().map((m) => m.id)).toEqual([A]);
  expect(readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)).toMatchObject(
    { lifecycle: "open" }
  );
  // Two separate processes growing and rebuilding concurrently on the same SQLite index: both succeed and agree with
  // a full log fold.
  s.open(B);
  s.owner({ ending: "done", kind: "closed", matterId: A, refs: [] });
  s.owner({ kind: "reopened", matterId: A, refs: [] });
  const deletionsPath = join(import.meta.dir, "../corrections/deletions.ts");
  const indexModPath = join(import.meta.dir, "matter-index-reads.ts");
  const script = `
    const { NO_DELETIONS } = await import(${JSON.stringify(deletionsPath)});
    const { readMatterByIdIndexed, readOpenMattersIndexed } = await import(${JSON.stringify(indexModPath)});
    const open = readOpenMattersIndexed(NO_DELETIONS, ${JSON.stringify(s.file)}, ${JSON.stringify(s.index)}).map((m) => m.id).sort();
    const byId = readMatterByIdIndexed(${JSON.stringify(A)}, NO_DELETIONS, ${JSON.stringify(s.file)}, ${JSON.stringify(s.index)})?.lifecycle;
    console.log(JSON.stringify({ byId, open }));
  `;
  const runChild = () =>
    Bun.spawn([process.execPath, "-e", script], {
      stderr: "pipe",
      stdout: "pipe",
    });
  const p1 = runChild();
  const p2 = runChild();
  const [c1, c2] = await Promise.all([p1.exited, p2.exited]);
  const [o1, o2] = await Promise.all([
    new Response(p1.stdout).text(),
    new Response(p2.stdout).text(),
  ]);
  expect(c1).toBe(0);
  expect(c2).toBe(0);
  expect(JSON.parse(o1)).toEqual({ byId: "open", open: [A, B] });
  expect(JSON.parse(o2)).toEqual({ byId: "open", open: [A, B] });
});
test("matter-index-keeps-log-order: touching an older matter keeps open matters and due watches in log order, matching the full fold", () => {
  const s = setup();
  s.open(A);
  s.open(B);
  s.open(C);
  expect(s.read().map((m) => m.id)).toEqual([A, B, C]);
  // Touch A via incremental grow: its position stays first, matching the full fold.
  s.owner({
    action: "feedback",
    feedback: "useful",
    kind: "control",
    matterId: A,
  });
  const indexed = s.read();
  const full = projectMatterLog(NO_DELETIONS, undefined, s.file).matters;
  expect(indexed.map((m) => m.id)).toEqual([A, B, C]);
  expect(indexed).toEqual(full);
  expect(s.storedRow(A)?.position).toBeLessThan(s.storedRow(B)?.position ?? 0);
  expect(s.storedRow(B)?.position).toBeLessThan(s.storedRow(C)?.position ?? 0);
  // Busy fallback returns the exact same log order too.
  s.owner({
    action: "feedback",
    feedback: "useful",
    kind: "control",
    matterId: B,
  });
  const blocker = new Database(s.index);
  blocker.run("begin immediate");
  try {
    expect(
      readOpenMattersIndexed(NO_DELETIONS, s.file, s.index, 25).map((m) => m.id)
    ).toEqual([A, B, C]);
  } finally {
    blocker.run("rollback");
    blocker.close();
  }
});
test("matter-index-due-watches: an open matter whose watch's until passed", () => {
  const s = setup();
  s.open(A);
  s.open(B);
  const watch = (matterId: string, until: string) =>
    s.owner({
      kind: "watch",
      matterId,
      watch: {
        ends: false,
        expects: "Her reply",
        triggers: [{ person: "p-one" }],
        until,
      },
    });
  watch(A, "2026-12-03T09:00:00Z");
  watch(B, "2026-12-09T09:00:00Z");
  expect(
    readDueWatchesIndexed(
      new Date("2026-12-05T00:00:00Z"),
      NO_DELETIONS,
      s.file,
      s.index
    ).map((m) => m.id)
  ).toEqual([A]);
});
test("matter-index-corrupt-recovery-lock: a competing process protects corrupt db files until recovery owns the lock", async () => {
  const s = setup();
  s.open(A);
  s.read();
  const corrupt = "not a sqlite database";
  writeFileSync(s.index, corrupt);
  const script = `
    const { withSyncLock } = await import(${JSON.stringify(join(import.meta.dir, "../../core/lock.ts"))});
    const { readFileSync, readSync } = await import("node:fs");
    withSyncLock(${JSON.stringify(`${s.index}.lock`)}, () => {
      console.log("locked");
      if (readSync(0, Buffer.alloc(1), 0, 1, null) !== 1) {
        throw new Error("release never arrived");
      }
      if (readFileSync(${JSON.stringify(s.index)}, "utf8") !== ${JSON.stringify(corrupt)}) {
        throw new Error("another process removed the locked database");
      }
    });
  `;
  const holder = Bun.spawn([process.execPath, "-e", script], {
    stderr: "pipe",
    stdin: "pipe",
    stdout: "pipe",
  });
  const ready = holder.stdout.getReader();
  try {
    expect(new TextDecoder().decode((await ready.read()).value)).toContain(
      "locked"
    );
    // matter-index-busy-reads-snapshot: a held lock answers from the last committed index; a corrupt one answers none.
    expect(
      readOpenMattersIndexed(NO_DELETIONS, s.file, s.index, 25).map((m) => m.id)
    ).toEqual([]);
    expect(readFileSync(s.index, "utf8")).toBe(corrupt);
  } finally {
    holder.stdin.write("x");
    holder.stdin.end();
    ready.releaseLock();
  }
  expect(await holder.exited).toBe(0);
  expect(await new Response(holder.stderr).text()).toBe("");
  expect(s.read().map((m) => m.id)).toEqual([A]);
  expect(existsSync(`${s.index}.lock`)).toBe(false);
  // An unexpected read failure also releases the lock for the next caller.
  const db = new Database(s.index);
  db.run("update matters set matter_json = 'bad json'");
  db.close();
  expect(() => s.read()).toThrow();
  expect(existsSync(`${s.index}.lock`)).toBe(false);
});
test("matter-index-custom-log-default: custom logs own distinct caches, including fresh parent folders and explicit overrides", () => {
  const a = setup();
  const b = setup();
  a.open(A);
  b.open(B);
  expect(readOpenMattersIndexed(NO_DELETIONS, a.file).map((m) => m.id)).toEqual(
    [A]
  );
  expect(readMatterByIdIndexed(B, NO_DELETIONS, b.file)?.id).toBe(B);
  expect(readOpenMattersIndexed(NO_DELETIONS, a.file).map((m) => m.id)).toEqual(
    [A]
  );
  expect(readMergedInto(NO_DELETIONS, b.file)(B)).toBe(B);
  expect(
    readDueWatchesIndexed(
      new Date("2026-12-01T00:00:00Z"),
      NO_DELETIONS,
      a.file
    )
  ).toEqual([]);
  expect(
    readMattersSinceIndexed(0, NO_DELETIONS, a.file).map((m) => m.id)
  ).toEqual([A]);
  expect(existsSync(`${a.file}.sqlite`)).toBe(true);
  expect(existsSync(`${b.file}.sqlite`)).toBe(true);
  const nested = join(a.dir, "fresh", "nested", "override.sqlite");
  expect(
    readOpenMattersIndexed(NO_DELETIONS, a.file, nested).map((m) => m.id)
  ).toEqual([A]);
  expect(existsSync(nested)).toBe(true);
});
test("matter-index-extract-window: numeric source bounds exclude old, dropped and merged rows before decoding, on grow, rebuild and fallback", () => {
  const s = setup();
  const at = "2026-12-01T09:00:00Z";
  s.open(A, "2020-01-01T00:00:00Z");
  s.open(B, at);
  s.open(C, "2026-12-01T15:00:00+07:00"); // 08:00 UTC, earlier despite its larger text.
  s.owner({ ending: "done", kind: "closed", matterId: B, refs: [] });
  const read = () =>
    readMattersSinceIndexed(Date.parse(at), NO_DELETIONS, s.file, s.index);
  expect(read().map((m) => m.id)).toEqual([B]);
  expect(s.storedRow(B)?.latest_ref_at).toBe(Date.parse(at));
  s.owner({
    kind: "step",
    matterId: C,
    owes: "owner",
    refs: [
      { at, ref: "msg:whatsapp|new" },
      { at: "2030-01-01T00:00:00Z", ref: "msg:whatsapp|second" },
    ],
    text: "Confirm booking",
  });
  expect(read().map((m) => m.id)).toEqual([B, C]);
  expect(s.storedRow(C)?.latest_ref_at).toBe(Date.parse(at));
  // A recent event citing an old record must not make old matter A relevant.
  s.owner({
    kind: "revised",
    matterId: A,
    refs: [{ at: "2020-02-01T00:00:00Z", ref: "msg:whatsapp|old" }],
  });
  expect(read().map((m) => m.id)).toEqual([B, C]);
  s.owner({ ending: "dropped", kind: "closed", matterId: C, refs: [] });
  expect(read().map((m) => m.id)).toEqual([B]);
  expect(s.storedRow(C)?.latest_ref_at).toBeNull();
  s.owner({ into: B, kind: "merged_into", matterId: A });
  expect(read().map((m) => m.id)).toEqual([B]);
  expect(s.storedRow(A)?.latest_ref_at).toBeNull();
  const plan = s.queryDb((q) =>
    q
      .query<{ detail: string }, [number]>(
        "explain query plan select matter_json from matters where latest_ref_at >= ? order by position"
      )
      .all(Date.parse(at))
  );
  expect(
    plan.some((row) =>
      row.detail.includes("SEARCH matters USING INDEX matters_by_latest_ref")
    )
  ).toBe(true);
  const db = new Database(s.index);
  // Ten years of synthetic closed history: no unrelated JSON may be decoded.
  db.run(`with recursive history(n) as (
    select 1 union all select n + 1 from history where n < 100000
  ) insert into matters
    (id, position, status, merged_into, primary_ref, latest_ref_at, matter_json, holds_json, accepted_json)
    select 'old-' || n, n, 'closed', null, 'old-ref', 0, 'bad json', '[]', '[]' from history`);
  // If filtering happened after decoding, these unrelated rows would break the read.
  db.run("update matters set matter_json = 'bad json' where id != ?", [B]);
  db.close();
  expect(read().map((m) => m.id)).toEqual([B]);
  rmSync(s.index);
  expect(read().map((m) => m.id)).toEqual([B]);
  const deleted = { ...NO_DELETIONS, refs: new Set([`msg:whatsapp|${B}`]) };
  expect(
    readMattersSinceIndexed(Date.parse(at), deleted, s.file, s.index)
  ).toEqual([]);
  expect(read().map((m) => m.id)).toEqual([B]);
  const owner = takeOwned(`${s.index}.lock`);
  expect(owner).not.toBeNull();
  try {
    expect(
      readMattersSinceIndexed(
        Date.parse(at),
        NO_DELETIONS,
        s.file,
        s.index,
        0
      ).map((m) => m.id)
    ).toEqual([B]);
  } finally {
    releasePath(`${s.index}.lock`, owner ?? undefined);
  }
});
test("matter-index-log-vanished-under-lock: a log lost while acquiring the lock never permits a stale indexed lookup", async () => {
  const fileLocks = await import("../../core/lock");
  const s = setup();
  s.open(A);
  s.read();
  const db = new Database(s.index);
  db.run("update matters set matter_json = 'bad json'");
  db.close();
  const original = fileLocks.withSyncLock;
  const lock = spyOn(fileLocks, "withSyncLock").mockImplementation(
    <T>(path: string, run: () => T, every?: number, timeout?: number) =>
      original(
        path,
        () => {
          rmSync(s.file);
          return run();
        },
        every,
        timeout
      )
  );
  try {
    expect(readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)).toBeNull();
  } finally {
    lock.mockRestore();
  }
});
test("matter-index-typed-lock-timeout & matter-index-busy-reads-snapshot: a lock timeout answers from the last snapshot by its type, never its message", async () => {
  const s = setup();
  s.open(A);
  s.read();
  const locks = await import("../../core/lock");
  const lock = spyOn(locks, "withSyncLock").mockImplementation(() => {
    throw new locks.SyncLockTimeout("unrelated timeout wording");
  });
  try {
    expect(readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)?.id).toBe(A);
    const message = `lock held for 10000 ms: ${s.index}.lock`;
    lock.mockImplementation(() => {
      throw new Error(message);
    });
    expect(() =>
      readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)
    ).toThrow(message);
  } finally {
    lock.mockRestore();
  }
});
test("matter-index-qualified-deletion: qualified refs and rejected closures invalidate a warm index and rebuild an older index", () => {
  const s = setup();
  s.owner({
    goal: "Fix the roof",
    kind: "opened",
    matterId: A,
    origin: "ask",
    people: [],
    primary: { at: "2026-12-01T09:00:00Z", channel: "whatsapp", ref: "w-plan" },
    projects: [],
  });
  s.owner({
    action: "reject_close",
    kind: "control",
    matterId: A,
    rejectedRefs: ["msg:whatsapp|w-done"],
  });
  expect(
    readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)?.rejectedClosures
  ).toEqual(["msg:whatsapp|w-done"]);
  const d = { ...NO_DELETIONS, refs: new Set(["msg:whatsapp|w-done"]) };
  expect(
    readMatterByIdIndexed(A, d, s.file, s.index)?.rejectedClosures ?? []
  ).toEqual([]);
  const db = new Database(s.index);
  try {
    expect(
      db
        .query("select ref from log_refs where ref = ?")
        .get("msg:whatsapp|w-plan")
    ).not.toBeNull();
    db.run("pragma user_version = 7");
    db.run("delete from log_refs");
  } finally {
    db.close();
  }
  expect(
    readMatterByIdIndexed(
      A,
      { ...NO_DELETIONS, refs: new Set(["msg:whatsapp|w-plan"]) },
      s.file,
      s.index
    )
  ).toBeNull();
});
test("undo-reads-log-event-ids: indexed citations survive warm reads and rebuilds; deleted anchors disappear", () => {
  const s = setup();
  s.open(A);
  const closed = s.owner({
    ending: "done",
    kind: "closed",
    matterId: A,
    refs: [],
  });
  if (!closed.event) {
    throw new Error("expected close");
  }
  const anchor = closed.event.id;
  s.read();
  s.owner({ kind: "reopened", matterId: A, refs: [], undoes: anchor });
  const read = (deletions = NO_DELETIONS) =>
    readMatterWithEventsIndexed(A, deletions, s.file, s.index)?.events;
  const accepted = read();
  expect(accepted?.at(-1)).toMatchObject({
    by: "owner",
    kind: "reopened",
    undoes: anchor,
  });
  expect(read()).toEqual(accepted);
  rmSync(s.index, { force: true });
  expect(read()).toEqual(accepted);
  const d = { ...NO_DELETIONS, refs: new Set([anchor]) };
  expect(read(d)?.some((e) => e.id === anchor)).toBe(false);
});
