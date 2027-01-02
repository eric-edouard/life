import { expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { readLineCount } from "../../core/file-lines";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_WORD } from "../../core/life-names";
import { Correction } from "../../records/correction";
import { Extracted } from "../../records/extracted";
import { InferredPerson } from "../../records/inferred-person";
import { isListed, LedgerEntry } from "../../records/ledger-entry";
import { Observation } from "../../records/observation";
import { Supersession } from "../../records/supersession";
import { action, unit } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceStore,
} from "../../test-data/store-fixtures";
import { apply } from "../../voice-server/voice-server-feed";
import * as voiceStores from "../../voice-server/voice-store";
import {
  CORRECTIONS,
  EXTRACTED,
  INFERRED,
  LEDGER,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNITS,
} from "../store/memory-paths";
import { matchesFilter } from "./change-feed-items";
import { changeFeed, readObservation } from "./changes";
import { feedPage, fileSource, listSource } from "./feed-page";

/** A feed source of `lines` as they are now. */
const asSource = (s: { lines: string[]; name: string }) =>
  listSource(s.name, s.lines);

const CursorSchema = z.record(z.string(), z.number());
const decodeCursor = (cursor: string) =>
  CursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));

/** Pages through the sources with `limit`, appending `between` after each page, until the feed is drained. */
function drain(
  sources: { lines: string[]; name: string }[],
  limit: number,
  between: (page: number) => void = () => undefined,
  keep = (_line: string) => true
) {
  const seen: string[] = [];
  let cursor = {};
  for (let page = 0; page < 50; page += 1) {
    const r = feedPage(sources.map(asSource), cursor, limit, (_s, line) =>
      keep(line) ? line : null
    );
    expect(r.items.length).toBeLessThanOrEqual(limit);
    seen.push(...r.items);
    cursor = decodeCursor(r.cursor);
    between(page);
    if (r.items.length === 0 && r.remaining === 0) {
      return seen;
    }
  }
  throw new Error("never drained");
}

test("the feed returns every line once across pages, with lines appended to any source meanwhile", () => {
  const a = { lines: ["a0", "a1", "a2"], name: "a" };
  const b = { lines: ["b0", "b1"], name: "b" };
  const seen = drain([a, b], 2, (page) => {
    if (page === 0) {
      a.lines.push("a3"); // to a source the cursor already passed
    }
    if (page === 2) {
      b.lines.push("b2");
      a.lines.push("a4");
    }
  });
  expect(seen.sort()).toEqual(
    ["a0", "a1", "a2", "a3", "a4", "b0", "b1", "b2"].sort()
  );
});

test("a filter skips lines without losing any match, and `remaining` counts only matches", () => {
  const s = { lines: ["x0", "y1", "x2", "y3", "x4", "x5"], name: "s" };
  const first = feedPage([asSource(s)], {}, 2, (_n, l) =>
    l.startsWith("x") ? l : null
  );
  expect(first.items).toEqual(["x0", "x2"]);
  expect(first.remaining).toBe(2);
  expect(drain([s], 1, undefined, (l) => l.startsWith("x"))).toEqual([
    "x0",
    "x2",
    "x4",
    "x5",
  ]);
});

test("a source read to its end moves the cursor to its end, past rows it skips (a store's sparse rows)", () => {
  const sparse = {
    end: 10,
    name: "s",
    rows: (from: number) =>
      (
        [
          [2, "a"],
          [7, "b"],
        ] as [number, string][]
      ).filter(([n]) => n >= from),
  };
  const first = feedPage([sparse], {}, 1, (_s, l) => l);
  expect(first.items).toEqual(["a"]);
  const second = feedPage(
    [sparse],
    decodeCursor(first.cursor),
    5,
    (_s, l) => l
  );
  expect(second.items).toEqual(["b"]);
  expect(
    JSON.parse(Buffer.from(second.cursor, "base64url").toString())
  ).toEqual({ s: 10 });
});

test("a cursor past the end of a ledger (it shrank) is an error, not a silent restart", () => {
  const s = { lines: ["a"], name: "s" };
  expect(() => feedPage([asSource(s)], { s: 2 }, 5, (_n, l) => l)).toThrow(
    "cursor is past the end of s"
  );
});

test("changes about task:<id> is one task's history: its ask, updates and replies, no other action", async () => {
  const ask = "entry_00000000000a";
  const own = (kind: LedgerEntry["kind"], target: string, n: number) =>
    action({
      id: `entry_${String(n).padStart(12, "0")}`,
      instruction: undefined,
      kind,
      target,
    });
  try {
    appendJsonl(LEDGER, LedgerEntry, [
      action({ id: ask, kind: "ask", target: AGENT_WORD }),
      own("update", ask, 1),
      own("reply", ask, 2),
      own("reply", "chat", 3),
      own("update", "entry_00000000000b", 4),
      own("add", "reminder:12", 5),
    ]);
    const { items } = await changeFeed({ about: `task:${ask}` });
    expect(items.map((i) => i.type)).toEqual([
      "ledger.ask",
      "ledger.update",
      "ledger.reply",
    ]);
  } finally {
    rmSync(LEDGER, { force: true });
  }
});

// Regression case: handed-context-outlives-a-deletion, in the feed: the note may restate what he deleted.
test("Life's note for a worker is never fed, on a forward or a start; the rest of the line is", async () => {
  const context = "The made-up secret beacon";
  const line = (id: string, after: object) =>
    action({
      after: { agent: "agent_service", ...after },
      id,
      kind: "ask",
      target: AGENT_WORD,
    });
  try {
    appendJsonl(LEDGER, LedgerEntry, [
      line("entry_00000000000d", { context, to: "asg_1" }),
      line("entry_00000000000e", {
        agentChange: { action: "start", context, name: "Pages" },
      }),
    ]);
    const { items } = await changeFeed({ types: ["ledger"] });
    expect(items).toHaveLength(2);
    expect(JSON.stringify(items)).not.toContain("beacon");
    expect(JSON.stringify(items)).toContain("asg_1");
    expect(JSON.stringify(items)).toContain("Pages");
  } finally {
    rmSync(LEDGER, { force: true });
  }
});

test("a legacy complaint line is never fed, nor listed", async () => {
  const complaint = action({
    after: {
      agent: "agent_service",
      complaint: { card: null, ref: "name:dre" },
    },
    id: "entry_00000000000c",
    kind: "ask",
    target: AGENT_WORD,
  });
  try {
    appendJsonl(LEDGER, LedgerEntry, [complaint]);
    expect(
      (await changeFeed({ about: "task:entry_00000000000c" })).items
    ).toEqual([]);
    expect(isListed(complaint)).toBe(false);
  } finally {
    rmSync(LEDGER, { force: true });
  }
});

test("a run filter takes the id as runs gives it, or bare", () => {
  const it = {
    about: [],
    recordedAt: "t",
    run: "2026-10-18T09-56-02.943Z",
    type: "observation.extracted",
  };
  expect(
    matchesFilter(it, { run: "memory.extract/2026-10-18T09-56-02.943Z" })
  ).toBe(true);
  expect(matchesFilter(it, { run: "2026-10-18T09-56-02.943Z" })).toBe(true);
  expect(
    matchesFilter(it, { run: "memory.extract/2026-10-17T00-00-00.000Z" })
  ).toBe(false);
});

test("a source the cursor has reached is not read", () => {
  const unread = {
    end: 1,
    name: "b",
    rows: () => {
      throw new Error("read");
    },
  };
  const page = feedPage(
    [asSource({ lines: ["a0"], name: "a" }), unread],
    { b: 1 },
    5,
    (_s, l) => l
  );
  expect(page.items).toEqual(["a0"]);
});

// Regression (#852's verdict): a file source read every unread line at once, so a page of one item held them all while
// it counted what remains. It holds one block of lines at a time now.
test("a one-item page of a file holds one block of its lines at a time and counts exactly what remains", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-feed-")), "f.jsonl");
  const lines = Array.from({ length: 5000 }, (_, n) => `line ${n}`);
  writeFileSync(path, `${lines.join("\n")}\n`);
  readLineCount(path);
  const spy = spyOn(await import("node:fs"), "readSync");
  const page = feedPage([fileSource(path, "f")], {}, 1, (_s, line) =>
    line.endsWith("7") ? line : null
  );
  const largest = Math.max(
    ...spy.mock.calls.map((c) => Number((c as unknown[])[3]))
  );
  spy.mockRestore();
  expect(page.items).toEqual(["line 7"]);
  expect(page.remaining).toBe(499);
  expect(largest).toBe(
    Buffer.byteLength(`${lines.slice(1024, 2048).join("\n")}\n`)
  );
});

// deleted-means-gone (audit 2026-12-19 #1): the status reads name a deleted observation by its ids, never his words.
test("a deleted observation's words never reach the change feed or read_observation", async () => {
  const o: Observation = {
    area: null,
    at: "2026-10-14T10:02:00.000Z",
    confidence: 0.95,
    date: "2026-10-14",
    id: "obs_00000000dead",
    importance: 3,
    madeBy: {
      engine: "claude",
      model: "test",
      prompt: "p",
      run: "2026-10-14T10-00-00Z",
      unitHash: "c".repeat(16),
    },
    quote: "the made-up secret lantern code",
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: "m9" },
    speaker: "person:me",
    subjects: ["person:me"],
    text: "A made-up lantern fact",
    type: "news",
    tz: "UTC",
    unit: "unit_00000000dead",
    validFrom: "2026-10-14",
    validTo: null,
    when: null,
  };
  const month = join(OBSERVATIONS, "2026-10.jsonl");
  try {
    appendJsonl(month, Observation, [o]);
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-10-14T11:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["msg:whatsapp|m9"],
        said: "made-up digest",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const { items } = await changeFeed({ types: ["observation"] });
    const it = items.find((i) => i.type === "observation.extracted");
    expect(it?.status).toEqual({ state: "deleted" });
    expect(it?.record).toEqual({ id: o.id, madeBy: o.madeBy, unit: o.unit });
    expect(JSON.stringify(items)).not.toContain("lantern");
    await expect(readObservation(o.id)).rejects.toThrow("was deleted");
  } finally {
    rmSync(month, { force: true });
    rmSync(CORRECTIONS, { force: true });
  }
});

// deleted-means-gone (follow-up to #3602): a supersession's why and an inferred person's quotes are read from his words too.
test("a supersession's why and an inferred person's quote from words he deleted never reach the change feed", async () => {
  const oldHash = "d".repeat(16);
  const madeBy = {
    engine: "claude" as const,
    model: "test",
    prompt: "p",
    run: "2026-10-14T10-00-00Z",
  };
  const o: Observation = {
    area: null,
    at: "2026-10-14T10:02:00.000Z",
    confidence: 0.95,
    date: "2026-10-14",
    id: "obs_00000000beef",
    importance: 3,
    madeBy: { ...madeBy, unitHash: oldHash },
    quote: "a made-up quote",
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: "m7" },
    speaker: "person:me",
    subjects: ["person:me"],
    text: "A made-up fact",
    type: "news",
    tz: "UTC",
    unit: "unit_00000000beef",
    validFrom: "2026-10-14",
    validTo: null,
    when: null,
  };
  // An older fact the deleted one replaced: kept, but the why was written from the deleted words.
  const older: Observation = {
    ...o,
    id: "obs_00000000cafe",
    madeBy: { ...madeBy, unitHash: "e".repeat(16) },
    source: { channel: "whatsapp", ref: "m1" },
    subjects: ["person:me", "person:inf_second-keeper"],
    unit: "unit_00000000cafe",
  };
  const evidence = (quote: string, unitId: string) => ({
    quote,
    unit: unitId,
  });
  const month = join(OBSERVATIONS, "2026-10.jsonl");
  const day = join(UNITS, "2026-10-14.jsonl");
  try {
    mkdirSync(UNITS, { recursive: true });
    writeFileSync(
      day,
      [o.unit, older.unit]
        .map((id) => `${JSON.stringify(unit({ date: "2026-10-14", id }))}\n`)
        .join("")
    );
    appendJsonl(month, Observation, [older, o]);
    appendJsonl(SUPERSESSIONS, Supersession, [
      {
        at: "2026-10-15T10:00:00.000Z",
        by: o.id,
        madeBy,
        observation: older.id,
        schemaVersion: 1,
        validTo: "2026-10-15",
        why: "the made-up lantern moved",
      },
    ]);
    appendJsonl(EXTRACTED, Extracted, [
      {
        at: "2026-10-14T10:02:00.000Z",
        observations: 1,
        prompt: "p",
        run: madeBy.run,
        schemaVersion: 1,
        unit: o.unit,
        unitHash: oldHash,
      },
    ]);
    appendJsonl(INFERRED, InferredPerson, [
      {
        area: null,
        at: "2026-10-14T12:00:00.000Z",
        confidence: 0.9,
        evidence: [
          evidence("the made-up lantern keeper", o.unit),
          evidence("a kept made-up line", "unit_000000000ok1"),
          evidence("the made-up lantern again", "unit_00000000gone"),
        ],
        id: "inf_made-up-keeper",
        madeBy,
        name: "a keeper",
        namesAndHandles: ["+10000000000"],
        project: null,
        relation: "a made-up neighbour",
        schemaVersion: 1,
      },
      // Every quote of this guess is gone: its name and relation came from deleted words.
      {
        area: null,
        at: "2026-10-14T12:00:00.000Z",
        confidence: 0.9,
        evidence: [evidence("the lantern maker", "unit_00000000gone")],
        id: "inf_second-keeper",
        madeBy,
        name: "the lantern maker",
        namesAndHandles: ["+10000000001"],
        project: null,
        relation: "makes the made-up lantern",
        schemaVersion: 1,
      },
    ]);
    // Deleted by the unit's hash alone (the unit read again), and one unit whole: no ref names the observation.
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-10-16T11:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [oldHash],
        refs: ["unit_00000000gone"],
        said: "made-up digest",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const { items } = await changeFeed({
      types: ["observation", "inferred_person"],
    });
    const s = items.find((i) => i.type === "observation.superseded");
    expect(s?.record).toMatchObject({
      by: o.id,
      observation: older.id,
      why: null,
    });
    const kept = items.find(
      (i) => (i.record as { id?: string }).id === older.id
    );
    expect(kept?.status).toMatchObject({
      by: o.id,
      state: "retired",
      why: null,
    });
    const read = await readObservation(older.id);
    expect(read.status).toMatchObject({ state: "retired", why: null });
    expect(
      read.subjects.find((x) => x.ref === "person:inf_second-keeper")
    ).toMatchObject({ inferred: { relation: null }, name: null });
    const p = items.find(
      (i) =>
        i.type === "inferred_person" &&
        JSON.stringify(i.record).includes('"inf_made-up-keeper"')
    );
    expect(p?.record).toMatchObject({
      evidence: [
        { deleted: true, unit: o.unit },
        { quote: "a kept made-up line", unit: "unit_000000000ok1" },
        { deleted: true, unit: "unit_00000000gone" },
      ],
    });
    expect(JSON.stringify(items)).not.toContain("lantern");
  } finally {
    for (const f of [
      month,
      day,
      SUPERSESSIONS,
      EXTRACTED,
      INFERRED,
      CORRECTIONS,
    ]) {
      rmSync(f, { force: true });
    }
  }
});

test("a turn deleted inside a voice chapter (never read again) takes the quotes from that chapter and the whys resting on it", async () => {
  const madeBy = {
    engine: "claude" as const,
    model: "test",
    prompt: "p",
    run: "2026-10-14T10-00-00Z",
  };
  const turn = "job-1:1@2026-10-14T10:01:00.000Z";
  const chapter = (id: string, key: string) =>
    unit({
      date: "2026-10-14",
      end: "2026-10-14T10:10:00.000Z",
      id,
      key,
      start: "2026-10-14T10:00:00.000Z",
      summary: "a made-up chapter",
    });
  const hit = chapter("unit_00000000c4a1", "c1");
  const kept = chapter("unit_00000000c4a2", "c2");
  // A fact citing the deleted turn, and the older fact it replaced, whose why rests on those words.
  const o: Observation = {
    area: null,
    at: "2026-10-14T10:02:00.000Z",
    confidence: 0.95,
    date: "2026-10-14",
    id: "obs_00000000c4a1",
    importance: 3,
    madeBy: { ...madeBy, unitHash: hit.hash },
    quote: "a made-up quote",
    schemaVersion: 1,
    source: { channel: "voice", ref: turn },
    speaker: "person:me",
    subjects: ["person:me"],
    text: "A made-up fact",
    type: "news",
    tz: "UTC",
    unit: hit.id,
    validFrom: "2026-10-14",
    validTo: null,
    when: null,
  };
  const older: Observation = {
    ...o,
    id: "obs_00000000c4a2",
    source: { channel: "voice", ref: "job-1:5@2026-10-14T10:05:00.000Z" },
    unit: kept.id,
  };
  const s = voiceStore();
  apply(
    s,
    pageFixture({
      conversations: [conversation("c1"), conversation("c2")],
      turns: [
        turnFixture(0, "2026-10-14T10:00:00.000Z", null, null, "c1"),
        turnFixture(1, "2026-10-14T10:01:00.000Z", null, null, "c1"),
        turnFixture(5, "2026-10-14T10:05:00.000Z", null, null, "c2"),
      ],
    })
  );
  const read = spyOn(voiceStores, "withCaughtUpStore").mockImplementation((r) =>
    Promise.resolve(r(s))
  );
  const month = join(OBSERVATIONS, "2026-10.jsonl");
  const day = join(UNITS, "2026-10-14.jsonl");
  try {
    mkdirSync(UNITS, { recursive: true });
    writeFileSync(
      day,
      [hit, kept].map((u) => `${JSON.stringify(u)}\n`).join("")
    );
    appendJsonl(month, Observation, [older, o]);
    appendJsonl(SUPERSESSIONS, Supersession, [
      {
        at: "2026-10-15T10:00:00.000Z",
        by: o.id,
        madeBy,
        observation: older.id,
        schemaVersion: 1,
        validTo: "2026-10-15",
        why: "the made-up lantern moved",
      },
    ]);
    appendJsonl(INFERRED, InferredPerson, [
      {
        area: null,
        at: "2026-10-14T12:00:00.000Z",
        confidence: 0.9,
        evidence: [
          { quote: "the made-up lantern keeper", unit: hit.id },
          { quote: "a kept made-up line", unit: kept.id },
        ],
        id: "inf_made-up-keeper",
        madeBy,
        name: "a keeper",
        namesAndHandles: ["+10000000000"],
        project: null,
        relation: "a made-up neighbour",
        schemaVersion: 1,
      },
    ]);
    // The door names the turn alone and no hash: a chapter is never read again (`planDeletion`).
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-10-16T11:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: [turn],
        said: "made-up digest",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const { items } = await changeFeed({
      types: ["observation", "inferred_person"],
    });
    const p = items.find((i) => i.type === "inferred_person");
    expect(p?.record).toMatchObject({
      evidence: [
        { deleted: true, unit: hit.id },
        { quote: "a kept made-up line", unit: kept.id },
      ],
    });
    expect(
      items.find((i) => i.type === "observation.superseded")?.record
    ).toMatchObject({ by: o.id, why: null });
    expect(JSON.stringify(items)).not.toContain("lantern");
  } finally {
    read.mockRestore();
    s.close();
    for (const f of [month, day, SUPERSESSIONS, INFERRED, CORRECTIONS]) {
      rmSync(f, { force: true });
    }
  }
});
