import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { iso, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { setSettings, settings } from "../../core/settings";
import { Correction } from "../../records/correction";
import type { SourceEvent } from "../../records/source";
import { buildIndex } from "../../test-data/build-index";
import { writePassages } from "../../test-data/write-passages";
import { cutOf } from "../corrections/deletions";
import { CORRECTIONS, PASSAGES } from "../store/memory-paths";
import { dayStart } from "../time/zone-store";
import { preparePassages, preparePassageTexts } from "./passage-writer";
import { passagesOf, readPassageCandidates, readPassages } from "./passages";
import { dayUnitId } from "./unit-ids";

const pathOf = () =>
  join(mkdtempSync(join(tmpdir(), "life-passages-")), "passages.sqlite");
const messages = (boundary: string) =>
  Array.from({ length: 30 }, (_, i): SourceEvent => ({
    at: iso(dayStart(boundary).getTime() + (i - 20) * MIN),
    chat: "room",
    fromMe: true,
    id: `m${i}`,
    sender: "owner",
    source: "line",
    text: `Message ${i}`,
  }));
const readerOf = (events: SourceEvent[]) => (from: Date, to?: Date) =>
  events.filter(
    (e) => e.at >= from.toISOString() && (!to || e.at < to.toISOString())
  );

for (const [before, after] of [
  ["2020-04-14", "2020-04-15"],
  ["2020-04-30", "2020-05-01"],
] as const) {
  test(`one passage owner and stable size cuts across ${after}`, () => {
    const all = messages(after);
    const path = pathOf();
    const read = readerOf(all);
    // Start on the later day: the preceding run must still anchor its 12-message phase.
    writePassages(
      read(dayStart(after), dayStart("2020-05-02")),
      { from: after, to: after },
      [],
      { line: read },
      path
    );
    writePassages(
      read(dayStart(before), dayStart(after)),
      { from: before, to: before },
      [],
      { line: read },
      path
    );
    writePassages(
      read(dayStart(after), dayStart("2020-05-02")),
      { from: after, to: after },
      [],
      { line: read },
      path
    );
    const rows = readPassages({}, false, path).sort((a, b) =>
      a.start.localeCompare(b.start)
    );
    expect(rows.map((p) => p.events.map((e) => e.id))).toEqual(
      passagesOf(all).map((p) => p.map((e) => e.id))
    );
    expect(new Set(rows.flatMap((p) => p.events.map((e) => e.id))).size).toBe(
      30
    );
    expect(
      rows.every((p) => {
        const first = p.events[0];
        return first !== undefined && p.unit === dayUnitId(first);
      })
    ).toBe(true);
    expect(rows.map((p) => p.events.length)).toEqual([12, 12, 6]);
  });
}

test("retry refreshes a former cross-midnight edge, including a deleted outside-window message", () => {
  const path = pathOf();
  const all = messages("2020-05-01");
  const write = (events: SourceEvent[]) =>
    writePassages(
      readerOf(events)(dayStart("2020-05-01")),
      { from: "2020-05-01", to: "2020-05-01" },
      [],
      { line: readerOf(events) },
      path
    );
  write(all);
  const changed = all.filter((e) => e.id !== "m19");
  write(changed);
  const rows = readPassages({}, false, path).sort((a, b) =>
    a.start.localeCompare(b.start)
  );
  expect(rows.map((p) => p.events.map((e) => e.id))).toEqual(
    passagesOf(changed).map((p) => p.map((e) => e.id))
  );
});

test("failed boundary read publishes nothing; empty retry removes its old rows", () => {
  const path = pathOf();
  const all = messages("2020-05-01");
  const window = { from: "2020-05-01", to: "2020-05-01" };
  expect(() =>
    preparePassages(
      all,
      window,
      [],
      {
        line: () => {
          throw new Error("unreadable");
        },
      },
      path
    )
  ).toThrow("unreadable");
  expect(readPassages({}, false, path)).toEqual([]);
  writePassages(all, window, [], { line: readerOf(all) }, path);
  writePassages([], window, [], { line: () => [] }, path);
  expect(readPassages({}, false, path)).toEqual([]);
});

test("a metadata index rebuild cannot erase passages; word/date candidates use stored hashes", () => {
  const path = pathOf();
  const all = messages("2020-05-01");
  writePassages(
    all,
    { from: "2020-04-30", to: "2020-05-01" },
    [],
    { line: readerOf(all) },
    path
  );
  const index = join(
    mkdtempSync(join(tmpdir(), "life-index-")),
    "index.sqlite"
  );
  buildIndex([], index, {
    corrections: [],
    live: new Set(),
    retired: new Map(),
    standing: new Map(),
  });
  const found = readPassageCandidates("message 29", {}, false, path, true);
  expect(found.count).toBe(1);
  expect(found.hashes.every((p) => p.hash.length === 64)).toBe(true);
  expect(
    readPassages({}, false, path, found.held)
      .flatMap((p) => p.events)
      .at(-1)?.id
  ).toBe("m29");
  expect(
    readPassageCandidates("message", { from: "2021-01-01" }, false, path).count
  ).toBe(0);
});

test("a natural run touching a deferred zone day is deferred whole across midnight", () => {
  const path = pathOf();
  const all = messages("2020-05-01");
  const read = readerOf(all);
  writePassages(
    read(dayStart("2020-05-01")),
    { from: "2020-05-01", to: "2020-05-01" },
    [],
    { line: read },
    path,
    new Set(["2020-04-30"])
  );
  expect(readPassages({}, false, path)).toEqual([]);
});

test("edge storage reads are shared across chats and skipped when the closest event is far from midnight", () => {
  const path = pathOf();
  const all = Array.from({ length: 100 }, (_, i) =>
    messages("2020-05-01").map((e) => ({
      ...e,
      chat: `room${i}`,
      id: `${i}:${e.id}`,
    }))
  ).flat();
  let reads = 0;
  const read = (from: Date, to?: Date) => {
    reads += 1;
    return readerOf(all)(from, to);
  };
  writePassages(
    readerOf(all)(dayStart("2020-05-01")),
    { from: "2020-05-01", to: "2020-05-01" },
    [],
    { line: read },
    path
  );
  expect(reads).toBe(1);
  reads = 0;
  const seed = all[0];
  if (seed === undefined) {
    throw new Error("expected fixture message");
  }
  const middle = [
    {
      ...seed,
      at: iso(dayStart("2020-05-03").getTime() + 12 * 60 * MIN),
    },
  ];
  writePassages(
    middle,
    { from: "2020-05-03", to: "2020-05-03" },
    [],
    { line: read },
    path
  );
  expect(reads).toBe(0);
});

test("disabled cached sources disappear from lexical and vector candidates and return when enabled", () => {
  const path = pathOf();
  const all = messages("2020-05-01");
  const before = settings().sources;
  try {
    setSettings({ sources: ["line"] });
    writePassages(
      all,
      { from: "2020-04-30", to: "2020-05-01" },
      [],
      { line: readerOf(all) },
      path
    );
    expect(
      readPassageCandidates("message", {}, false, path, true).hashes.length
    ).toBeGreaterThan(0);
    setSettings({ sources: [] });
    expect(readPassageCandidates("message", {}, false, path, true)).toEqual({
      count: 0,
      hashes: [],
      held: [],
    });
    expect(readPassages({}, false, path)).toEqual([]);
    setSettings({ sources: ["line"] });
    expect(
      readPassageCandidates("message", {}, false, path, true).count
    ).toBeGreaterThan(0);
  } finally {
    setSettings({ sources: before });
  }
});

test("embedding passage selection shares the enabled filter even when a source is unavailable", () => {
  const all = messages("2020-05-01");
  writePassages(
    all,
    { from: "2020-04-30", to: "2020-05-01" },
    [],
    { line: readerOf(all) },
    PASSAGES
  );
  const before = settings().sources;
  try {
    for (const enabled of [true, false, true]) {
      setSettings({ sources: enabled ? ["line"] : [] });
      const db = new Database(":memory:");
      try {
        preparePassageTexts(db);
        const rows = db
          .query<{ text: string }, []>("select text from passage_texts")
          .all();
        const expected = new Set(
          passagesOf(all).map((group) => group.map((e) => e.text).join("\n"))
        );
        expect(rows.filter((row) => expected.has(row.text))).toHaveLength(
          enabled ? 3 : 0
        );
      } finally {
        db.close();
      }
    }
  } finally {
    setSettings({ sources: before });
  }
});

test("each photo is a passage of its own, found by its description", () => {
  const path = pathOf();
  const photos = ["10:00", "10:01"].map((time, i): SourceEvent => ({
    at: `2020-04-14T${time}:00.000Z`,
    chat: "photos",
    fromMe: true,
    id: `photos:P${i}`,
    photo: {
      description: i ? "A red kite." : "A plate of fish.",
      pictured: [],
      scenes: [],
    },
    sender: "me",
    source: "photos",
    text: i ? "photo · A red kite." : "photo · A plate of fish.",
  }));
  writePassages(
    photos,
    { from: "2020-04-14", to: "2020-04-14" },
    [],
    { photos: readerOf(photos) },
    path
  );
  const before = settings().sources;
  try {
    setSettings({ sources: ["photos"] });
    expect(
      readPassages({}, false, path)
        .map((p) => p.id)
        .sort()
    ).toEqual(["photos|photos:P0", "photos|photos:P1"]);
  } finally {
    setSettings({ sources: before });
  }
});

const CALL_LINE = /^\(audio call, 1 min, timing unverified\)$/u;

test("a phone call in a chat is searched by its line, in the passage of the messages around it", () => {
  const at = (min: number) =>
    iso(Date.parse("2026-11-10T09:00:00.000Z") + min * MIN);
  const said = (
    id: string,
    min: number,
    more: Partial<SourceEvent>
  ): SourceEvent => ({
    at: at(min),
    chat: "c1",
    fromMe: false,
    id,
    sender: "ana",
    source: "whatsapp",
    text: "",
    ...more,
  });
  const [passage, ...rest] = passagesOf([
    said("m1", 0, { text: "calling you" }),
    said("m2", 1, {
      phoneCall: {
        history: { at: at(1), seconds: 90 },
        seconds: 90,
        video: false,
      },
    }),
    said("m3", 4, { text: "thanks" }),
  ]);
  expect(rest).toEqual([]);
  expect(passage?.[1]?.phoneCall).toBeUndefined();
  expect(passage?.map((e) => e.text)).toEqual([
    "calling you",
    expect.stringMatching(CALL_LINE),
    "thanks",
  ]);
});

test.each([
  [90, CALL_LINE],
  [0, /^\(audio call, outcome differs between WhatsApp records\)$/],
] as const)(
  "cached WhatsApp passages omit call cuts and retain outcome conflicts with native seconds %s",
  (seconds, label) => {
    const day = "2026-11-10";
    const at = iso(dayStart(day).getTime() + MIN);
    const call: SourceEvent = {
      at,
      chat: "c1",
      fromMe: false,
      id: "whatsapp:c1/cached-call",
      phoneCall: { history: { at, seconds }, seconds: 90, video: false },
      sender: "ana",
      source: "whatsapp",
      text: "",
    };
    const path = pathOf();
    writePassages(
      [call],
      { from: day, to: day },
      [],
      { whatsapp: readerOf([call]) },
      path
    );
    const read = () => readPassages({}, false, path)[0]?.events[0];
    expect(read()?.phoneCall).toBeUndefined();
    expect(read()?.text).toMatch(label);
    const db = new Database(path);
    db.run("update passages set events = ?", [JSON.stringify([call])]);
    db.close();
    expect(read()?.phoneCall).toBeUndefined();
    expect(read()?.text).toMatch(label);
  }
);

test("cached passages honor live deletions and cuts immediately without rewriting passages.sqlite, isolated by source", () => {
  const day = "2026-11-12";
  const at = (m: number) => iso(dayStart(day).getTime() + m * MIN);
  const wa: SourceEvent[] = [
    {
      at: at(1),
      chat: "c1",
      fromMe: false,
      id: "m1",
      sender: "ana",
      source: "whatsapp",
      text: "hello neighbor",
    },
    {
      at: at(2),
      chat: "c1",
      fromMe: false,
      id: "m2",
      sender: "ana",
      source: "whatsapp",
      text: "secret lantern code",
    },
    {
      at: at(3),
      chat: "c1",
      fromMe: false,
      id: "m3",
      sender: "ana",
      source: "whatsapp",
      text: "see you soon",
    },
  ];
  const im: SourceEvent[] = [
    {
      at: at(2),
      chat: "c2",
      fromMe: false,
      id: "m2",
      sender: "ben",
      source: "imessage",
      text: "harbor lantern delivery",
    },
  ];
  const path = pathOf();
  writePassages(
    [...wa, ...im],
    { from: day, to: day },
    [],
    { imessage: readerOf(im), whatsapp: readerOf(wa) },
    path
  );
  try {
    expect(readPassageCandidates("lantern", {}, false, path).count).toBe(2);
    // Cut "lantern" from whatsapp|m2: WhatsApp no longer matches "lantern", iMessage|m2 still does.
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-11-12T12:00:00.000Z",
        cuts: [cutOf("msg:whatsapp|m2", "secret lantern code", 7, 14)],
        kind: "deleted",
        oldHashes: [],
        refs: [],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const afterCut = readPassageCandidates("lantern", {}, false, path, true);
    expect(afterCut.count).toBe(1);
    expect(afterCut.held).toEqual(["imessage|m2"]);
    // Stale WhatsApp hash is excluded from vector candidates after a cut.
    expect(afterCut.hashes.map((h) => h.id)).toEqual(["imessage|m2"]);
    // Neighboring message in WhatsApp passage stays visible with the cut words blanked.
    const waRows = readPassages({}, false, path, ["whatsapp|m1"]);
    expect(waRows[0]?.events.map((e) => e.text)).toEqual([
      "hello neighbor",
      "secret         code",
      "see you soon",
    ]);

    // Delete whatsapp|m2 whole: m2 disappears from the WhatsApp passage, imessage|m2 remains untouched.
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-11-12T12:01:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["msg:whatsapp|m2"],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    expect(
      readPassages({}, false, path, ["whatsapp|m1"])[0]?.events.map((e) => e.id)
    ).toEqual(["m1", "m3"]);
    expect(
      readPassages({}, false, path, ["imessage|m2"])[0]?.events.map(
        (e) => e.text
      )
    ).toEqual(["harbor lantern delivery"]);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

test("passage deletion filtering ignores thread refs, catches reaction onId and bare refs, and invalidates on new deletions or db writes", () => {
  const day = "2026-11-14";
  const at = (m: number) => iso(dayStart(day).getTime() + m * MIN);
  const events: SourceEvent[] = [
    {
      at: at(1),
      chat: "c1",
      fromMe: false,
      id: "m1",
      reaction: { key: "👍", onId: "m0", onText: "secret harbor" },
      sender: "ana",
      source: "whatsapp",
      text: "liked secret harbor",
    },
    {
      at: at(60),
      chat: "c2",
      fromMe: false,
      id: "bare-id-99",
      sender: "ben",
      source: "imessage",
      text: "copper compass note",
    },
  ];
  const path = pathOf();
  writePassages(
    events,
    { from: day, to: day },
    [],
    {
      imessage: readerOf(events.filter((e) => e.source === "imessage")),
      whatsapp: readerOf(events.filter((e) => e.source === "whatsapp")),
    },
    path
  );
  try {
    // Thread entry deletion leaves all chat passages intact.
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-11-14T12:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["thread:42"],
        said: "delete thread entry",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const afterThread = readPassageCandidates("harbor", {}, false, path, true);
    expect(afterThread.count).toBe(1);
    expect(afterThread.hashes.map((h) => h.id).sort()).toEqual([
      "imessage|bare-id-99",
      "whatsapp|m1",
    ]);

    // Deleting reaction target msg:whatsapp|m0 invalidates the WhatsApp passage hash via reaction.onId.
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-11-14T12:01:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["msg:whatsapp|m0"],
        said: "delete reaction target",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const afterReaction = readPassageCandidates(
      "compass",
      {},
      false,
      path,
      true
    );
    expect(afterReaction.hashes.map((h) => h.id)).toEqual([
      "imessage|bare-id-99",
    ]);
    expect(afterReaction.count).toBe(1);

    // Deleting a bare ref removes the matching passage immediately (cache invalidated by new deletion).
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-11-14T12:02:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["bare-id-99"],
        said: "delete bare ref",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const afterBare = readPassageCandidates("compass", {}, false, path, true);
    expect(afterBare.count).toBe(0);
    expect(afterBare.hashes).toEqual([]);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

test("stale-passage cache invalidates when passages.sqlite is rewritten with unchanged deletions", () => {
  const day = "2026-11-15";
  const at = (m: number) => iso(dayStart(day).getTime() + m * MIN);
  const path = pathOf();
  const initial: SourceEvent[] = [
    {
      at: at(1),
      chat: "c1",
      fromMe: false,
      id: "m1",
      sender: "ana",
      source: "whatsapp",
      text: "copper lantern signal",
    },
    {
      at: at(60),
      chat: "c1",
      fromMe: false,
      id: "m2",
      sender: "ana",
      source: "whatsapp",
      text: "silver harbor beacon",
    },
  ];
  writePassages(
    initial,
    { from: day, to: day },
    [],
    { whatsapp: readerOf(initial) },
    path
  );
  try {
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-11-15T12:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["msg:whatsapp|m1"],
        said: "delete m1",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    // Warm cache: m1 is excluded, m2 is present.
    const warmed = readPassageCandidates("beacon", {}, false, path, true);
    expect(warmed.count).toBe(1);
    expect(warmed.hashes.map((h) => h.id)).toEqual(["whatsapp|m2"]);

    // Republish passages.sqlite at the same path with unchanged deletions: m2 now holds deleted id m1,
    // and m3 is a brand-new unaffected passage.
    const replaced: SourceEvent[] = [
      {
        at: at(1),
        chat: "c1",
        fromMe: false,
        id: "m2",
        sender: "ana",
        source: "whatsapp",
        text: "silver harbor beacon",
      },
      {
        at: at(2),
        chat: "c1",
        fromMe: false,
        id: "m1",
        sender: "ana",
        source: "whatsapp",
        text: "deleted secret word",
      },
      {
        at: at(120),
        chat: "c1",
        fromMe: false,
        id: "m3",
        sender: "ana",
        source: "whatsapp",
        text: "fresh harbor beacon",
      },
    ];
    writePassages(
      replaced,
      { from: day, to: day },
      [],
      { whatsapp: readerOf(replaced) },
      path
    );
    const afterWrite = readPassageCandidates("secret", {}, false, path, true);
    expect(afterWrite.count).toBe(0);
    // whatsapp|m2 now contains deleted m1 so its pre-deletion hash must be excluded; whatsapp|m3 stays.
    expect(afterWrite.hashes.map((h) => h.id)).toEqual(["whatsapp|m3"]);
    expect(readPassageCandidates("beacon", {}, false, path, true).count).toBe(
      2
    );
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

test("accumulated deletions past 256 refs still filter in SQL without parsing unaffected rows", () => {
  const day = "2026-11-16";
  const at = (m: number) => iso(dayStart(day).getTime() + m * MIN);
  const path = pathOf();
  const events: SourceEvent[] = Array.from({ length: 40 }, (_, i) => ({
    at: at(i * 40),
    chat: `c${i}`,
    fromMe: false,
    id: `keep_${i}`,
    sender: "ana",
    source: "whatsapp",
    text: `ordinary message ${i}`,
  }));
  writePassages(
    events,
    { from: day, to: day },
    [],
    { whatsapp: readerOf(events) },
    path
  );
  try {
    const manyRefs = Array.from(
      { length: 300 },
      (_, i) => `msg:whatsapp|absent_${i}`
    );
    manyRefs.push("msg:whatsapp|keep_5");
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-11-16T12:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: manyRefs,
        said: "delete many",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    // Prime deletions cache so JSON.parse count measures only passage-events parsing.
    readPassageCandidates("ordinary", {}, false, path, false);
    // Force a fresh stale-passage lookup by using a new path copy or counting after warm:
    // Instead, count JSON.parse calls on a fresh path with the same 301 deletions already loaded.
    const path2 = pathOf();
    writePassages(
      events,
      { from: day, to: day },
      [],
      { whatsapp: readerOf(events) },
      path2
    );
    const parseSpy = spyOn(JSON, "parse");
    try {
      const found = readPassageCandidates("ordinary", {}, false, path2, true);
      expect(found.count).toBe(39);
      expect(found.hashes).toHaveLength(39);
      expect(found.hashes.some((h) => h.id === "whatsapp|keep_5")).toBe(false);
      // Only the 1 affected row (keep_5) should have its events JSON parsed, never all 40 rows.
      expect(parseSpy).toHaveBeenCalledTimes(1);
    } finally {
      parseSpy.mockRestore();
    }
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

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
