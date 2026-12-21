import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test as it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NO_DELETIONS } from "../corrections/deletions";
import { CANDIDATE_LIMIT, openIndexOfMatters } from "./matter-candidates";
import { indexFileOf } from "./matter-index";
import {
  ARRIVAL_PREFIX,
  readArrivalPrefix,
  readOpenMatters,
} from "./matter-index-reads";
import { appendMatterEvent } from "./matter-writer";

const A = "matter_00000000000a";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "life-matter-index-bounded-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  const index = indexFileOf(file);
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
  const close = (matterId: string) =>
    appendMatterEvent(
      {
        at: "2026-12-02T09:00:00Z",
        by: "owner",
        ending: "done",
        kind: "closed",
        matterId,
        refs: [],
      },
      { d: NO_DELETIONS, file }
    );
  const read = (d = NO_DELETIONS) => readOpenMatters(d, file, index);
  const queryDb = <T>(fn: (db: Database) => T): T => {
    const db = new Database(index, { readonly: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  return { close, file, open, queryDb, read };
}

describe("matters-bounded-passes", () => {
  it("sizing merges active status ranges in log order and stops at the candidate limit", () => {
    const s = setup();
    for (let i = 0; i <= CANDIDATE_LIMIT * 2; i += 1) {
      s.open(`matter_${String(i).padStart(A.length - "matter_".length, "0")}`);
    }
    s.close("matter_000000000001");
    const prefix = readArrivalPrefix(CANDIDATE_LIMIT, NO_DELETIONS, s.file);
    expect(prefix).toHaveLength(CANDIDATE_LIMIT);
    expect(openIndexOfMatters(prefix)).toStrictEqual(
      openIndexOfMatters(s.read())
    );
  });
  it("uses both status ranges without sorting or scanning the table", () => {
    const s = setup();
    s.open(A);
    const plan = s.queryDb((db) =>
      db
        .query<{ detail: string }, [number]>(
          `explain query plan ${ARRIVAL_PREFIX}`
        )
        .all(CANDIDATE_LIMIT)
        .map((r) => r.detail)
    );
    expect(plan.filter((x) => x.includes("matters_by_status"))).toHaveLength(2);
    expect(plan.join(" ")).not.toContain("TEMP B-TREE");
    expect(plan.join(" ")).not.toContain("SCAN matters");
  });
  it("stores ask_due_at as null when no owed step has a finite due date", () => {
    const s = setup();
    s.open(A);
    s.read();
    const row = s.queryDb((db) =>
      db
        .query<{ ask_due_at: number | null }, [string]>(
          "select ask_due_at from matters where id = ?"
        )
        .get(A)
    );
    expect(row?.ask_due_at).toBeNull();
  });
});
