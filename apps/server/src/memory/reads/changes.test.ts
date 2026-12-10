import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLineCount } from "../../core/file-lines";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_WORD } from "../../core/life-names";
import { isListed, LedgerEntry } from "../../records/ledger-entry";
import { action } from "../../test-data/record-fixtures";
import { LEDGER } from "../store/memory-paths";
import {
  changeFeed,
  feedPage,
  fileSource,
  listSource,
  matchesFilter,
} from "./changes";

/** A feed source of `lines` as they are now. */
const asSource = (s: { lines: string[]; name: string }) =>
  listSource(s.name, s.lines);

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
    cursor = JSON.parse(Buffer.from(r.cursor, "base64url").toString());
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
    JSON.parse(Buffer.from(first.cursor, "base64url").toString()),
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

test("his complaint is never fed, nor listed: its words and card reach the caretaker alone", async () => {
  const complaint = action({
    after: { agent: "desk", complaint: { card: null, ref: "name:dre" } },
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
