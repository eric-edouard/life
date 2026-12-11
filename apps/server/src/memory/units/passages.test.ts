import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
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
  Array.from(
    { length: 30 },
    (_, i): SourceEvent => ({
      at: iso(dayStart(boundary).getTime() + (i - 20) * MIN),
      chat: "room",
      fromMe: true,
      id: `m${i}`,
      sender: "owner",
      source: "line",
      text: `Message ${i}`,
    })
  );
const readerOf = (events: SourceEvent[]) => (from: Date, to?: Date) =>
  events.filter(
    (e) => e.at >= from.toISOString() && (!to || e.at < to.toISOString())
  );

for (const [before, after] of [
  ["2020-04-14", "2020-04-15"],
  ["2020-04-30", "2020-05-01"],
]) {
  test(`one passage owner and stable size cuts across ${after}`, () => {
    const all = messages(after as string);
    const path = pathOf();
    const read = readerOf(all);
    // Start on the later day: the preceding run must still anchor its 12-message phase.
    writePassages(
      read(dayStart(after as string), dayStart("2020-05-02")),
      { from: after as string, to: after as string },
      [],
      { line: read },
      path
    );
    writePassages(
      read(dayStart(before as string), dayStart(after as string)),
      { from: before as string, to: before as string },
      [],
      { line: read },
      path
    );
    writePassages(
      read(dayStart(after as string), dayStart("2020-05-02")),
      { from: after as string, to: after as string },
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
      rows.every((p) => p.unit === dayUnitId(p.events[0] as SourceEvent))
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
  const middle = [
    {
      ...(all[0] as SourceEvent),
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
        const expected = passagesOf(all).map((group) =>
          group.map((e) => e.text).join("\n")
        );
        expect(rows.filter((row) => expected.includes(row.text))).toHaveLength(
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
  const photos = ["10:00", "10:01"].map(
    (time, i): SourceEvent => ({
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
    })
  );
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
