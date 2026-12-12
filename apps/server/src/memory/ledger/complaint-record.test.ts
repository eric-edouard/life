import { expect, test } from "bun:test";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { writeWhole } from "../../core/files";
import type { LedgerEntry } from "../../records/ledger-entry";
import { COMPLAINTS, recordComplaints } from "./complaint-record";
import { stageOf } from "./complaint-stage";

// The complaint record: one row per complaint in ledger order, a torn last line dropped first, a bad row (earlier, or
// whole and last) shown, never rewritten. Made-up asks.

const OBSERVER_PROMPT = /^memory-matter-observer\./;
const STAGE_INPUTS = {
  inferred: [],
  prompts: { "matter-observer": "memory-matter-observer.v0" },
};
const complaint = (n: number, card: unknown): LedgerEntry => ({
  after: {
    agent: "desk",
    complaint: {
      card,
      cause: "c",
      isAsShown: true,
      ref: "r",
      report: false,
      shown: "s",
      ...stageOf(card, STAGE_INPUTS),
    },
  },
  at: `2026-11-20T09:0${n}:00.000Z`,
  id: `entry_00000000000${n}`,
  instruction: {
    at: "2026-11-20T09:00:00.000Z",
    quote: "Test: wrong",
    ref: `complaint:k${n}`,
  },
  kind: "ask",
  result: "ok",
  schemaVersion: 1,
  target: "agent",
  via: "connector",
  why: "test",
});
const asks = (): string[] =>
  readFileSync(COMPLAINTS, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).ask);

test("a row per complaint, once, in ledger order; a torn last line is dropped and its complaint's row written again; a bad row, whole last line or earlier, throws and stays", () => {
  rmSync(COMPLAINTS, { force: true });
  try {
    const one = complaint(1, { group: "ending" });
    const two = complaint(2, null);
    expect(recordComplaints([one])).toEqual([
      expect.objectContaining({
        kind: "ending",
        prompt: expect.stringMatching(OBSERVER_PROMPT),
        stage: "matter-observer",
      }),
    ]);
    appendFileSync(COMPLAINTS, '{"ask":"entry_0000000');
    expect(
      recordComplaints([one, two]).map((r) => [r.ask, r.kind, r.stage])
    ).toEqual([[two.id, "unknown", "unknown"]]);
    expect(recordComplaints([one, two])).toEqual([]);
    expect(asks()).toEqual([one.id, two.id]);
    // A whole row cut before its newline is kept, not written twice.
    const whole = readFileSync(COMPLAINTS, "utf8").trimEnd();
    rmSync(COMPLAINTS);
    appendFileSync(COMPLAINTS, whole);
    expect(recordComplaints([one, two])).toEqual([]);
    expect(asks()).toEqual([one.id, two.id]);
    // A whole last line that is not a row (another version) is kept, its error shown.
    const other = JSON.stringify({
      ...JSON.parse(whole.split("\n")[0] ?? ""),
      schemaVersion: 2,
    });
    rmSync(COMPLAINTS);
    appendFileSync(COMPLAINTS, other);
    expect(() => recordComplaints([one])).toThrow("schemaVersion");
    expect(readFileSync(COMPLAINTS, "utf8")).toBe(other);
    rmSync(COMPLAINTS);
    appendFileSync(COMPLAINTS, "not json\n");
    expect(() => recordComplaints([one])).toThrow();
    expect(readFileSync(COMPLAINTS, "utf8")).toBe("not json\n");
  } finally {
    rmSync(COMPLAINTS, { force: true });
  }
});

test("the tail is mended by bytes, behind rows that hold: after non-ASCII text a whole row stays whole; a bad whole row before a torn tail throws, nothing cut", () => {
  rmSync(COMPLAINTS, { force: true });
  try {
    const row = `${JSON.stringify({ ask: "entry_00000000000a", at: "2026-11-20T09:00:00.000Z", kind: "name", prompt: null, schemaVersion: 1, stage: "étape nommée" })}\n`;
    const held = { ...complaint(1, null), id: "entry_00000000000a" };
    writeWhole(COMPLAINTS, `${row}{"ask":"entry_0`);
    expect(recordComplaints([held])).toEqual([]);
    expect(readFileSync(COMPLAINTS, "utf8")).toBe(row);
    const bad = row.replace('"schemaVersion":1', '"schemaVersion":2');
    writeWhole(COMPLAINTS, `${bad}{"ask":"entry_0`);
    expect(() => recordComplaints([held])).toThrow("schemaVersion");
    expect(readFileSync(COMPLAINTS, "utf8")).toBe(`${bad}{"ask":"entry_0`);
  } finally {
    rmSync(COMPLAINTS, { force: true });
  }
});

// Regression (case complaint-record-old-kind): a row of a renamed kind made the agent service's complaints fail every tick.
test("a row it cannot read holds only a complaint to record, named by its file and line; with none, nothing is read", () => {
  rmSync(COMPLAINTS, { force: true });
  try {
    const row = `${JSON.stringify({ ask: "entry_00000000000a", at: "2026-11-20T09:00:00.000Z", kind: "name", prompt: null, schemaVersion: 1, stage: "names" })}\n`;
    writeWhole(
      COMPLAINTS,
      `${row}${row.replace('"kind":"name"', '"kind":"retired kind"')}`
    );
    expect(recordComplaints([])).toEqual([]);
    expect(() => recordComplaints([complaint(1, null)])).toThrow(
      `${COMPLAINTS} line 2: kind:`
    );
  } finally {
    rmSync(COMPLAINTS, { force: true });
  }
});

test("a guessed person's prompt is the one its guess was made with, else unknown; never the episodes prompt now", () => {
  const guess = {
    area: null,
    at: "2026-11-01T09:00:00.000Z",
    confidence: 0.6,
    evidence: [{ quote: "Test: see you Friday", unit: "u1" }],
    id: "inf_test-kit",
    madeBy: {
      engine: "codex" as const,
      model: "m",
      prompt: "memory-episodes.v3",
      run: "r",
    },
    name: "Test Kit",
    namesAndHandles: ["Test Kit"],
    project: null,
    relation: "a neighbour",
    schemaVersion: 1,
  };
  const inputs = { inferred: [guess], prompts: {} };
  expect(
    stageOf({ group: "guessed person", ref: "person:inf_test-kit" }, inputs)
  ).toEqual({
    kind: "guessed person",
    prompt: "memory-episodes.v3",
    stage: "episodes",
  });
  expect(
    stageOf({ group: "guessed person", ref: "person:inf_test-gone" }, inputs)
      .prompt
  ).toBe("unknown");
});
