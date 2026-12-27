import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { Correction } from "../../records/correction";
import type { SourceEvent } from "../../records/source";
import { writePassages } from "../../test-data/write-passages";
import { CORRECTIONS } from "../store/memory-paths";
import { readPassageCandidates } from "./passages";

const pathOf = () =>
  join(mkdtempSync(join(tmpdir(), "life-passages-")), "passages.sqlite");

const readerOf = (events: SourceEvent[]) => (from: Date, to?: Date) =>
  events.filter(
    (e) =>
      e.at >= from.toISOString() &&
      (to === undefined || e.at < to.toISOString())
  );

test("passage_search FTS5 trigram index stays consistent across replacements, matches substrings + short terms, and honors deletions", () => {
  const path = pathOf();
  const day1 = "2020-06-14";
  const day2 = "2020-06-15";
  const ev = (
    chat: string,
    at: string,
    text: string,
    id: string
  ): SourceEvent => ({
    at,
    chat,
    fromMe: false,
    id,
    sender: "ana",
    source: "whatsapp",
    text,
  });
  const initial = [
    ev("chat-fts", `${day1}T10:00:00Z`, "dinner at 8pm", "m1"),
    ev("chat-fts2", `${day1}T11:00:00Z`, "lunch meeting", "m2"),
  ];
  writePassages(
    initial,
    { from: day1, to: day1 },
    [],
    { whatsapp: readerOf(initial) },
    path
  );
  // Substring (>=3 chars) + short term (<3 chars) both match through trigram FTS5 + shortTerm instr().
  expect(readPassageCandidates("nner at", {}, false, path, true).held).toEqual([
    "whatsapp|m1",
  ]);
  // Trigger a real PK conflict without pre-deleting day1's row (write updated m1 on day2 in day2's window)
  // so ON CONFLICT(id) DO UPDATE + passages_au fires and keeps external-content FTS5 strictly in sync.
  const updated = [
    ev("chat-fts", `${day2}T10:00:00Z`, "breakfast at 9am", "m1"),
  ];
  writePassages(
    updated,
    { from: day2, to: day2 },
    [],
    { whatsapp: readerOf(updated) },
    path
  );
  const db = new Database(path);
  let unitOfM1: string | undefined;
  try {
    expect(() =>
      db.run(
        "insert into passage_search(passage_search, rank) values('integrity-check', 1)"
      )
    ).not.toThrow();
    expect(
      db
        .query<{ rowid: number }, []>(
          `select rowid from passage_search where passage_search match '"din"'`
        )
        .all()
    ).toEqual([]);
    unitOfM1 = db
      .query<{ unit: string }, [string]>(
        "select unit from passages where id = ?"
      )
      .get("whatsapp|m1")?.unit;
  } finally {
    db.close();
  }
  expect(readPassageCandidates("dinner", {}, false, path, true).held).toEqual(
    []
  );
  expect(readPassageCandidates("fast at", {}, false, path, true).held).toEqual([
    "whatsapp|m1",
  ]);

  // Warm unbounded hash cache, then delete whole unit and verify cache invalidates immediately.
  const beforeDel = readPassageCandidates("breakfast", {}, false, path, true);
  expect(beforeDel.hashes.map((h) => h.id)).toContain("whatsapp|m1");
  if (typeof unitOfM1 !== "string") {
    throw new TypeError("expected whatsapp|m1 unit id");
  }
  try {
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-11-16T12:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: [unitOfM1],
        said: "delete unit",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const afterDel = readPassageCandidates("breakfast", {}, false, path, true);
    expect(afterDel.hashes.map((h) => h.id)).not.toContain("whatsapp|m1");
    expect(afterDel.held).toEqual([]);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

test("a store an older recipe wrote is searched in every script and by title after the next write", () => {
  const path = pathOf();
  const day = "2020-06-14";
  const note: SourceEvent = {
    at: `${day}T10:00:00Z`,
    chat: "n",
    chatName: "Garden",
    fromMe: true,
    id: "n1",
    sender: "me",
    source: "notes",
    text: "Αθήνα lantern",
  };
  const read = { notes: readerOf([note]) };
  writePassages([note], { from: day, to: day }, [], read, path);
  const db = new Database(path);
  db.run("update passages set normalized = 'lantern'");
  // A plugin he took out since left a titled passage: it stops no write.
  db.run(
    `insert into passages select 'old-notes|1', unit, 'old-notes', chat, start, end, hash, text, events, normalized, run_start, run_end from passages`
  );
  db.run("pragma user_version = 0");
  db.close();
  const heldFor = (words: string) =>
    readPassageCandidates(words, {}, false, path).held;
  expect(heldFor("garden")).toEqual([]);
  // Another day's write leaves the note's own row alone.
  const later = "2020-08-01";
  writePassages([], { from: later, to: later }, [], { notes: () => [] }, path);
  for (const words of ["garden lantern", "ΑΘΗΝΑ", "lant"]) {
    expect(heldFor(words)).toEqual(["notes|n1"]);
  }
  expect(() =>
    writePassages([], { from: later, to: later }, [], { notes: () => [] }, path)
  ).not.toThrow();
});
