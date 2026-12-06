import { afterEach, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeWhole } from "../../core/files";
import { NO_DELETIONS } from "../deletions";
import { appendMatterEvent, projectMatterLog } from "./matter-events";
import {
  readDueWatchesIndexed,
  readMatterByIdIndexed,
  readOpenMattersIndexed,
} from "./matter-index";

// The open-matter index: folds only new lines, holds only open and closing matters, rebuilds when it can't be trusted.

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
  const index = join(dir, "matter-index.json");
  const open = (id: string, at = "2026-12-01T09:00:00Z") =>
    appendMatterEvent(
      {
        at,
        by: "owner",
        goal: `Goal of ${id}`,
        kind: "opened",
        matterId: id,
        origin: "ask",
        people: [],
        primary: { at, ref: `msg:whatsapp|${id}` },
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
  const stored = () => JSON.parse(readFileSync(index, "utf8"));
  return { file, index, open, owner, read, stored };
}

const A = "matter_00000000001a";
const B = "matter_00000000001b";
const C = "matter_00000000001c";

test("matter-index-incremental: a read folds only the lines appended since, and reads as the whole log does", () => {
  const s = setup();
  s.open(A);
  expect(s.read().map((m) => m.id)).toEqual([A]);
  const firstEnd = s.stored().end;
  s.open(B);
  s.owner({ kind: "pin", matterId: A, pin: { field: "goal", value: "New" } });
  // A line past the index written by no writer would be folded whole only on a rebuild: the index must not re-read
  // what it already folded, so a garbled byte before its end goes unseen.
  const bytes = readFileSync(s.file);
  bytes[1] = "#".charCodeAt(0);
  writeFileSync(s.file, bytes);
  // Same inode and birth time (written in place), so the index is trusted.
  const read = s.read();
  expect(read.map((m) => [m.id, m.goal])).toEqual([
    [A, "New"],
    [B, `Goal of ${B}`],
  ]);
  expect(s.stored().end).toBeGreaterThan(firstEnd);
});

test("matter-index-open-only: a closed matter leaves the index, its id kept; a reopen folds the whole log again", () => {
  const s = setup();
  s.open(A);
  s.open(B);
  s.owner({ ending: "done", kind: "closed", matterId: A, refs: [] });
  expect(s.read().map((m) => m.id)).toEqual([B]);
  expect(s.stored().closedIds).toEqual([A]);
  expect(s.stored().matters.map((m: { id: string }) => m.id)).toEqual([B]);
  expect(s.stored().holds.every(([k]: [string]) => !k.startsWith(A))).toBe(
    true
  );
  s.owner({ kind: "reopened", matterId: A, refs: [] });
  expect(
    s
      .read()
      .map((m) => m.id)
      .sort()
  ).toEqual([A, B]);
  expect(s.stored().closedIds).toEqual([]);
  expect(readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)).toMatchObject(
    { lifecycle: "open" }
  );
});

test("matter-index-closed-by-id: a closed matter is read from the whole log; one never opened is none", () => {
  const s = setup();
  s.open(A);
  s.owner({ ending: "dropped", kind: "closed", matterId: A, refs: [] });
  expect(readMatterByIdIndexed(A, NO_DELETIONS, s.file, s.index)).toMatchObject(
    { closed: { ending: "dropped" }, lifecycle: "closed" }
  );
  expect(
    readMatterByIdIndexed(C, NO_DELETIONS, s.file, s.index)
  ).toBeUndefined();
});

test("matter-index-deletions: a new deletion folds the whole log again without what it takes", () => {
  const s = setup();
  s.open(A);
  s.open(B);
  expect(s.read()).toHaveLength(2);
  const d = { ...NO_DELETIONS, refs: new Set([`msg:whatsapp|${A}`]) };
  expect(s.read(d).map((m) => m.id)).toEqual([B]);
  expect(s.read(d)).toEqual(projectMatterLog(d, undefined, s.file).matters);
});

test("matter-index-recovers: a missing, corrupt or other-version index, or a replaced or shrunk log, folds whole again", () => {
  const s = setup();
  s.open(A);
  s.read();
  writeFileSync(s.index, "{not json");
  expect(s.read().map((m) => m.id)).toEqual([A]);
  writeFileSync(s.index, JSON.stringify({ ...s.stored(), version: 0 }));
  expect(s.read().map((m) => m.id)).toEqual([A]);
  rmSync(s.index);
  expect(s.read().map((m) => m.id)).toEqual([A]);
  // A replaced log (`writeWhole`, a migration or a restore) with another matter.
  s.open(B);
  const lines = readFileSync(s.file, "utf8").split("\n");
  writeWhole(s.file, `${lines[1]}\n`);
  expect(s.read().map((m) => m.id)).toEqual([B]);
  // A torn last line waits for its newline.
  appendFileSync(s.file, '{"half');
  expect(s.read().map((m) => m.id)).toEqual([B]);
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
