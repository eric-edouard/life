import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test as it } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as lock from "../../core/lock";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { NO_DELETIONS } from "../corrections/deletions";
import { removeProjection } from "../store/projection";
import { indexFileOf, syncAndRead } from "./matter-index";
import { readMatterById, readOpenMatters } from "./matter-index-reads";
import { INDEX_VERSION } from "./matter-index-schema";
import { appendMatterEvent } from "./matter-writer";

// Regression case: agent-service-freezes-on-matter-reads. Every read of an unchanged index took its lock and rewrote it:
// a poll's 1,700 reads held the agent service for seconds, his ask and his Stop waiting behind them.

const A = "matter_00000000000a";
const B = "matter_00000000000b";
const AT = "2026-12-01T09:00:00Z";
const dirs: string[] = [];
const spies: { mockRestore: () => void }[] = [];
afterEach(() => {
  for (const s of spies.splice(0)) {
    s.mockRestore();
  }
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, maxRetries: 5, recursive: true });
  }
});

const refOf = (id: string) => `msg:whatsapp|${id}`;
const openedLineOf = (id: string) => ({
  at: AT,
  by: "owner" as const,
  goal: `Goal of ${id}`,
  kind: "opened" as const,
  matterId: id,
  origin: "ask" as const,
  people: [],
  primary: { at: AT, ref: refOf(id) },
  projects: [],
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-index-covered-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  const index = indexFileOf(file);
  const open = (id: string) =>
    appendMatterEvent(openedLineOf(id), { d: NO_DELETIONS, file });
  const ids = (d: Deletions = NO_DELETIONS) =>
    readOpenMatters(d, file).map((m) => m.id);
  return { dir, file, ids, index, open };
}

/** Counts the locked turns taken from here on. */
const countLocks = () => {
  const spy = spyOn(lock, "withSyncLock");
  spies.push(spy);
  return () => spy.mock.calls.length;
};

const filesOf = (index: string) =>
  ["", "-wal"].map((suffix) => {
    const s = statSync(`${index}${suffix}`, { throwIfNoEntry: false });
    return s && s.size > 0 ? [s.ino, s.mtimeMs, s.size] : null;
  });

describe("a matter read of an index that covers its log", () => {
  it("takes no lock and writes nothing, 100 times over", () => {
    const s = setup();
    s.open(A);
    expect(s.ids()).toStrictEqual([A]);
    const before = filesOf(s.index);
    const locks = countLocks();
    for (let i = 0; i < 100; i += 1) {
      expect(readMatterById(A, NO_DELETIONS, s.file)?.id).toBe(A);
    }
    expect(locks()).toBe(0);
    expect(filesOf(s.index)).toStrictEqual(before);
  });

  it("holds the next line appended past Life's writer, as another process does, then reads free again", () => {
    const s = setup();
    s.open(A);
    expect(s.ids()).toStrictEqual([A]);
    const [line] = readFileSync(s.file, "utf-8").trim().split("\n");
    appendFileSync(s.file, `${(line ?? "").replaceAll(A, B)}\n`);
    expect(s.ids()).toStrictEqual([A, B]);
    const locks = countLocks();
    expect(s.ids()).toStrictEqual([A, B]);
    expect(locks()).toBe(0);
  });

  it("hides a deleted matter in the very next read, its line appended as another process does", () => {
    const s = setup();
    s.open(A);
    s.open(B);
    const corrections = join(s.dir, "corrections.jsonl");
    writeFileSync(corrections, "");
    expect(s.ids(deletionsNow(corrections))).toStrictEqual([A, B]);
    appendFileSync(
      corrections,
      `${JSON.stringify({
        at: "2026-12-02T09:00:00Z",
        kind: "deleted",
        refs: [refOf(A)],
        said: "delete it",
        schemaVersion: 1,
        withSources: true,
      })}\n`
    );
    expect(s.ids(deletionsNow(corrections))).toStrictEqual([B]);
    const locks = countLocks();
    expect(s.ids(deletionsNow(corrections))).toStrictEqual([B]);
    expect(locks()).toBe(0);
    // The stamp is the caller's deletions, both ways.
    expect(s.ids()).toStrictEqual([A, B]);
  });

  it.each([INDEX_VERSION - 1, INDEX_VERSION + 1])(
    "takes the lock and rebuilds an index of version %p",
    (version) => {
      const s = setup();
      s.open(A);
      expect(s.ids()).toStrictEqual([A]);
      const db = new Database(s.index);
      db.run("update matters set matter_json = '{}'");
      db.run(`pragma user_version = ${version}`);
      db.close();
      const locks = countLocks();
      expect(s.ids()).toStrictEqual([A]);
      expect(locks()).toBe(1);
    }
  );

  it("takes the lock and rebuilds a missing index", () => {
    const s = setup();
    s.open(A);
    expect(s.ids()).toStrictEqual([A]);
    removeProjection(s.index);
    const locks = countLocks();
    expect(s.ids()).toStrictEqual([A]);
    expect(locks()).toBe(1);
    expect(existsSync(s.index)).toBe(true);
  });

  it("takes the lock when the index is busy", () => {
    const s = setup();
    s.open(A);
    expect(s.ids()).toStrictEqual([A]);
    const locks = countLocks();
    let reads = 0;
    const read = () => {
      reads += 1;
      if (reads === 1) {
        throw Object.assign(new Error("database is locked"), {
          code: "SQLITE_BUSY",
        });
      }
      return "read under the lock";
    };
    expect(syncAndRead(NO_DELETIONS, s.file, s.index, read)).toBe(
      "read under the lock"
    );
    expect(locks()).toBe(1);
  });

  it("takes the lock and rebuilds a corrupt index", () => {
    const s = setup();
    s.open(A);
    removeProjection(s.index);
    writeFileSync(s.index, "not a database".repeat(1000));
    const locks = countLocks();
    expect(s.ids()).toStrictEqual([A]);
    expect(locks()).toBe(1);
    expect(s.ids()).toStrictEqual([A]);
    expect(locks()).toBe(1);
  });

  it("answers null for a log gone or emptied, whatever the index still holds", () => {
    const s = setup();
    s.open(A);
    expect(s.ids()).toStrictEqual([A]);
    const log = readFileSync(s.file, "utf-8");
    rmSync(s.file);
    expect(readMatterById(A, NO_DELETIONS, s.file)).toBeNull();
    writeFileSync(s.file, "");
    expect(readMatterById(A, NO_DELETIONS, s.file)).toBeNull();
    writeFileSync(s.file, log);
    expect(s.ids()).toStrictEqual([A]);
  });

  it("leaves out a half-written line until it is whole", () => {
    const s = setup();
    s.open(A);
    expect(s.ids()).toStrictEqual([A]);
    const [line] = readFileSync(s.file, "utf-8").trim().split("\n");
    const next = (line ?? "").replaceAll(A, B);
    appendFileSync(s.file, next.slice(0, 40));
    expect(s.ids()).toStrictEqual([A]);
    expect(s.ids()).toStrictEqual([A]);
    appendFileSync(s.file, `${next.slice(40)}\n`);
    expect(s.ids()).toStrictEqual([A, B]);
  });
});
