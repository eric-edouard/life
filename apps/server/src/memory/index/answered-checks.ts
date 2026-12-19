import type { Database } from "bun:sqlite";

import type { Correction } from "../../records/correction";
import { FactCheck, isEndingFactCheck } from "../../records/fact-check";
import { FactCheckAnswer } from "../../records/fact-check-answer";
import { correctionOfAnswer } from "../corrections/corrections";
import { FACT_CHECK_ANSWERS, FACT_CHECKS } from "../store/memory-paths";
import { idsOf, syncFile } from "../store/projection";
import { INDEX_PATH, markDirty, withMemoryStore } from "./memory-store";

// His answered fact checks in `index.sqlite`: `answered_checks` holds the latest answer per ref where the fold's `Map`
// keeps it (`seq`: the ref's first line), `ending_checks` the refs of the ending checks. Both files are frozen
// (docs/SCHEMA.md), so a page reads by key from the `(at, seq)` index, never the whole fold.

/** Syncs both fact-check files; every ref an answer or an ending check names goes to `index_dirty`. */
export function syncAnsweredChecksInDb(db: Database) {
  const forget = (table: string) => {
    markDirty(db, "ref", idsOf(db, `select ref as id from ${table}`));
    db.run(`delete from ${table}`);
  };
  const answers = syncFile(
    db,
    FACT_CHECK_ANSWERS,
    FactCheckAnswer,
    (rows, reset) => {
      if (reset) {
        forget("answered_checks");
      }
      let seq =
        db
          .query<{ n: number }, []>(
            "select coalesce(max(seq), 0) as n from answered_checks"
          )
          .get()?.n ?? 0;
      const upsert = db.query(
        "insert into answered_checks values (?1, ?2, ?3, ?4, ?5) on conflict(ref) do update set at = ?2, answer = ?3, note = ?4"
      );
      for (const a of rows) {
        seq += 1;
        upsert.run(a.ref, a.at, a.answer, a.note ?? null, seq);
      }
      markDirty(
        db,
        "ref",
        rows.map((a) => a.ref)
      );
    }
  );
  const endings = syncFile(db, FACT_CHECKS, FactCheck, (rows, reset) => {
    if (reset) {
      forget("ending_checks");
    }
    const ends = rows.flatMap((s) => (isEndingFactCheck(s) ? [s.ref] : []));
    const ins = db.query("insert or ignore into ending_checks values (?)");
    for (const ref of ends) {
      ins.run(ref);
    }
    markDirty(db, "ref", ends);
  });
  return answers || endings;
}

interface AnsweredRow {
  answer: FactCheckAnswer["answer"];
  at: string;
  ending: number;
  note: string | null;
  ref: string;
  seq: number;
}

const COLUMNS =
  "select ref, at, answer, note, seq, ref in (select ref from ending_checks) as ending from answered_checks";
const MAX_CHUNK = 512;

/** `answered_checks` newest first from `before`, by key continuation in chunks of `chunk` (doubling, capped), never by offset. */
function* answeredRowsBefore(db: Database, before: string, chunk: number) {
  const first = db.query<AnsweredRow, [string, number]>(
    `${COLUMNS} where at < ?1 order by at desc, seq asc limit ?2`
  );
  const next = db.query<AnsweredRow, [string, number, number]>(
    `${COLUMNS} where at < ?1 or (at = ?1 and seq > ?2) order by at desc, seq asc limit ?3`
  );
  let size = chunk;
  let rows = first.all(before, size);
  for (;;) {
    yield* rows;
    const after = rows.at(-1);
    if (!after || rows.length < size) {
      return;
    }
    size = Math.min(size * 2, MAX_CHUNK);
    rows = next.all(after.at, after.seq, size);
  }
}

/**
 * His answered fact checks as the corrections they read as, newest first by `at`; rows at one `at` in the fold's order
 * (`readAnsweredCorrections()` then a stable sort by `at` desc: the ref's first file line first). Strictly before
 * `before`; rows `keep` rejects are skipped and reading goes on, so a page is short only at the end. A page never splits
 * one instant: every row sharing the last kept row's `at` comes with it, so a page holds at most `limit` + (rows at that
 * one instant − 1). Read by key continuation from the `(at, seq)` index, never by offset.
 */
export function readAnsweredCorrectionsPage(
  q: {
    before?: string;
    keep?: (c: Correction) => boolean;
    limit: number;
  },
  path = INDEX_PATH
): { corrections: Correction[]; more: boolean } {
  return withMemoryStore((db) => {
    syncAnsweredChecksInDb(db);
    const corrections: Correction[] = [];
    let lastAt: string | undefined;
    for (const r of answeredRowsBefore(db, q.before ?? "\uffff", q.limit + 1)) {
      const c = correctionOfAnswer(
        { ...r, note: r.note ?? undefined, schemaVersion: 1 },
        r.ending === 1
      );
      if (!c || (q.keep && !q.keep(c))) {
        continue;
      }
      if (corrections.length >= q.limit && r.at !== lastAt) {
        return { corrections, more: true };
      }
      corrections.push(c);
      lastAt = r.at;
    }
    return { corrections, more: false };
  }, path);
}
