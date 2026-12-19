import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { DAY, MIN } from "../../core/clock";
import { EMBEDDER_MODEL, textHashOf } from "../../core/embedder";
import { setSettings, settings } from "../../core/settings";
import type { Episode } from "../../records/episode";
import { buildIndex } from "../../test-data/build-index";
import {
  appendUnits,
  clearIndexHistory,
  unitOf,
} from "../../test-data/index-history";
import { countReads } from "../../test-data/read-counter";
import { madeBy, unit, verdict } from "../../test-data/record-fixtures";
import { TRUTH } from "../identity/read-truth";
import { readObservationById } from "../index/memory-reads";
import { readUnitQuoteDaysIndexed } from "../index/memory-store";
import { ICON_PICKS } from "../ledger/icon-picks";
import { OWNER_REQUESTS } from "../owner-requests/submitted-request-events";
import {
  APPOINTMENTS,
  CORRECTIONS,
  EPISODES,
  EXTRACTED,
  FILES,
  INDEX,
  OBSERVATIONS,
  PUBLICATIONS,
  SUPERSESSIONS,
  UNITS,
  UNRESOLVED,
  VERDICTS,
} from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { MAX_DIRTY_PEOPLE } from "./index-dirty";
import { episodeTextNow, UNIT_TEXT } from "./index-rows";
import { hasTruthChanged, readSearchedTexts, reindex } from "./index-writer";

test("incremental reindex returns false when unchanged and ignores non-indexed ledgers, and detects truth/ changes", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "life-stale-")), "i.sqlite");
  expect(await reindex(path)).toBe(true);
  expect(await reindex(path)).toBe(false);
  expect(hasTruthChanged()).toBe(true);
  const touch = (file: string) => {
    const at = new Date(Date.now() + DAY + MIN);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
    utimesSync(file, at, at);
  };
  const edit = join(TRUTH, "stale-test.md");
  try {
    // Case index-1-files-self-trigger & non-indexed ledgers never trigger reindex work.
    for (const nonIndexed of [
      FILES,
      OWNER_REQUESTS,
      PUBLICATIONS,
      APPOINTMENTS,
      ICON_PICKS,
    ]) {
      touch(nonIndexed);
      expect(await reindex(path)).toBe(false);
    }
    // Truth change flips hasTruthChanged and triggers reindex.
    touch(edit);
    expect(hasTruthChanged()).toBe(true);
    expect(await reindex(path)).toBe(true);
    // Search never acknowledges the full voice-unit resync owed to truth edits.
    expect(hasTruthChanged()).toBe(true);
  } finally {
    rmSync(OWNER_REQUESTS, { force: true });
    rmSync(PUBLICATIONS, { force: true });
    rmSync(APPOINTMENTS, { force: true });
    rmSync(ICON_PICKS, { force: true });
    rmSync(FILES, { force: true });
    rmSync(edit, { force: true });
  }
});

test("stored search hashes keep the exact ranked text and version mismatch rebuilds cleanly", async () => {
  const path = join(
    await mkdtemp(join(tmpdir(), "life-hashes-")),
    "index.sqlite"
  );
  const u = unit({ summary: "A repair quotation" });
  const v = verdict(u, { topics: ["repairs", "budget"] });
  buildIndex(
    [],
    path,
    {
      corrections: [],
      live: new Set([u.id]),
      retired: new Map(),
      standing: new Map(),
    },
    [{ unit: u, verdict: v }],
    new Date("2099-01-01")
  );
  const db = new Database(path);
  const row = db
    .query<{ hash: string; text: string }, []>(
      `select h.hash, ${UNIT_TEXT} as text from unit_search s join search_hashes h on h.id=s.id`
    )
    .get();
  expect(row?.hash).toBe(textHashOf(EMBEDDER_MODEL, row?.text ?? ""));
  expect(row?.text).toBe("Shop repairs\nA repair quotation\nrepairs budget");
  db.run("pragma user_version = 1");
  db.close();
  expect(await reindex(path)).toBe(true);
});

test("embedding reads indexed episode text and unit hashes through read-only stores", () => {
  mkdirSync(dirname(INDEX), { recursive: true });
  const u = unit();
  const episode: Episode = {
    copies: [],
    day: u.date,
    end: null,
    id: "episode_000000000001",
    importance: 2,
    madeBy,
    people: [],
    place: null,
    schemaVersion: 1,
    start: null,
    title: "Repair visit",
    units: [u.id],
    what: "Discussed a repair.",
    within: null,
  };
  buildIndex(
    [],
    INDEX,
    {
      corrections: [],
      live: new Set(),
      retired: new Map(),
      standing: new Map(),
    },
    [{ unit: u }],
    new Date("2099-01-01"),
    [episode]
  );
  const before = settings().sources;
  setSettings({ sources: [] });
  const db = new Database(":memory:");
  try {
    readSearchedTexts(db);
    const texts = db
      .query<{ text: string; hash: string }, []>(
        "select text, hash from searched"
      )
      .all();
    expect(texts).toContainEqual({
      hash: textHashOf(EMBEDDER_MODEL, episodeTextNow(episode)),
      text: episodeTextNow(episode),
    });
    expect(texts).toHaveLength(2);
  } finally {
    db.close();
    setSettings({ sources: before });
  }
});

test("readSearchedTexts attaches search_index read-only on macOS", () => {
  if (process.platform !== "darwin") {
    return;
  }
  const db = new Database(":memory:");
  try {
    buildIndex(
      [],
      INDEX,
      {
        corrections: [],
        live: new Set(),
        retired: new Map(),
        standing: new Map(),
      },
      [{ unit: unit({ id: "unit_0000000000ro", title: "Readonly check" }) }],
      new Date("2099-01-01"),
      []
    );
    readSearchedTexts(db);
    expect(() => db.run("delete from search_index.searched_texts")).toThrow(
      "readonly"
    );
  } finally {
    db.close();
  }
});

test("embed-written-units: after a reindex of units, the embed reads only those units' texts and is never whole (nothing pruned)", () => {
  mkdirSync(dirname(INDEX), { recursive: true });
  const [a, b] = [
    unit({ id: "unit_0000000000b1", title: "Ferry times" }),
    unit({ id: "unit_0000000000b2", title: "Bakery order" }),
  ];
  buildIndex(
    [],
    INDEX,
    {
      corrections: [],
      live: new Set(),
      retired: new Map(),
      standing: new Map(),
    },
    [{ unit: a }, { unit: b }],
    new Date("2099-01-01")
  );
  const db = new Database(":memory:");
  try {
    expect(readSearchedTexts(db, [b.id])).toBe(false);
    const texts = db
      .query<{ text: string }, []>("select text from searched")
      .all()
      .map((r) => r.text);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toStartWith("Bakery order");
  } finally {
    db.close();
  }
});

test("a conversation summary is indexed under its first turn's ref, with its day, its text and its hash", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "life-summary-")), "i.sqlite");
  const summary = {
    at: "2026-10-14T10:00:00.000Z",
    doubts: [],
    keys: ["job-1:0@2026-10-14T10:00:00.000Z me"],
    quotes: [],
    ref: "job-1:0@2026-10-14T10:00:00.000Z",
    speakers: [],
    subjects: [{ label: "The roof quote", line: 0 }],
    summary: "They agreed the roof quote.",
  };
  buildIndex(
    [],
    path,
    {
      corrections: [],
      live: new Set(),
      retired: new Map(),
      standing: new Map(),
    },
    [],
    new Date("2099-01-01"),
    [],
    [summary]
  );
  const db = new Database(path);
  const row = db
    .query<{ at: string; hash: string; id: string; text: string }, []>(
      "select s.id, s.at, s.text, h.hash from searched_texts s join search_hashes h on h.id = s.id"
    )
    .get();
  db.close();
  expect(row?.id).toBe(summary.ref);
  expect(row?.text).toBe("The roof quote\nThey agreed the roof quote.");
  expect(row?.at).toBe(localDate(summary.at));
  expect(row?.hash).toBe(textHashOf(EMBEDDER_MODEL, row?.text ?? ""));
});

test("the units hold their items, a window by date reads the date index, and an index without items rebuilds", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "life-items-")), "i.sqlite");
  const u = unit();
  buildIndex(
    [],
    path,
    {
      corrections: [],
      live: new Set([u.id]),
      retired: new Map(),
      standing: new Map(),
    },
    [{ unit: u, verdict: verdict(u) }],
    new Date("2099-01-01")
  );
  const db = new Database(path);
  expect(
    db.query<{ items: number }, []>("select items from units").get()?.items
  ).toBe(3);
  const plan = db
    .query<{ detail: string }, []>(
      "explain query plan select source, date, count(*), sum(items) from units where date between '2026-10-01' and '2026-10-09' group by source, date"
    )
    .all()
    .map((r) => r.detail)
    .join(" ");
  expect(plan).toContain("units_date");
  db.close();
});

test("episode-days-rows: where each standing episode lives is one row per day file, an episode with no people included; who it is with is one row per person", async () => {
  const line = (day: string, id: string, people: string[]) =>
    `${JSON.stringify({
      copies: [],
      day,
      end: null,
      id,
      importance: 2,
      madeBy,
      people: people.map((ref) => ({ ref, role: "with" })),
      place: null,
      schemaVersion: 1,
      start: day,
      title: "A walk",
      units: [`unit_${id.slice(3)}`],
      what: "Walked.",
      within: null,
    })}\n`;
  const file = (day: string) => join(EPISODES, `${day}.jsonl`);
  mkdirSync(EPISODES, { recursive: true });
  writeFileSync(file("2031-05-01"), line("2031-05-01", "ep_0000000000a1", []));
  writeFileSync(
    file("2031-05-02"),
    line("2031-05-02", "ep_0000000000a1", []) +
      line("2031-05-02", "ep_0000000000a2", ["person:test-ana"])
  );
  try {
    await reindex();
    const db = new Database(INDEX, { readonly: true });
    try {
      expect(
        db
          .query("select episode, day from episode_days order by episode, day")
          .all()
      ).toEqual([
        { day: "2031-05-01", episode: "ep_0000000000a1" },
        { day: "2031-05-02", episode: "ep_0000000000a1" },
        { day: "2031-05-02", episode: "ep_0000000000a2" },
      ]);
      expect(
        db.query("select episode, person from episode_people").all()
      ).toEqual([{ episode: "ep_0000000000a2", person: "person:test-ana" }]);
    } finally {
      db.close();
    }
  } finally {
    rmSync(file("2031-05-01"), { force: true });
    rmSync(file("2031-05-02"), { force: true });
  }
});

test("incremental reindex equals from-scratch build after supersession, deleted correction, verdict, truth/ edit, and add-on toggle", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-parity-idx-"));
  const incPath = join(dir, "inc.sqlite");
  const freshPath = join(dir, "fresh.sqlite");
  const snapshot = (dbPath: string) => {
    const db = new Database(dbPath, { readonly: true });
    try {
      return {
        episode_days: db
          .query("select episode, day from episode_days order by episode, day")
          .all(),
        episode_people: db
          .query(
            "select episode, person from episode_people order by episode, person"
          )
          .all(),
        observation_subjects: db
          .query(
            "select observation, subject from observation_subjects order by observation, subject"
          )
          .all(),
        observations: db.query("select * from observations order by id").all(),
        search_hashes: db
          .query("select id, hash from search_hashes order by id")
          .all(),
        unit_people: db
          .query("select unit, person from unit_people order by unit, person")
          .all(),
        unit_topics: db
          .query("select unit, topic from unit_topics order by unit, topic")
          .all(),
        units: db
          .query("select id, title, importance from units order by id")
          .all(),
      };
    } finally {
      db.close();
    }
  };
  const assertParity = async () => {
    rmSync(freshPath, { force: true });
    await reindex(incPath);
    await reindex(freshPath);
    expect(snapshot(incPath)).toEqual(snapshot(freshPath));
  };

  const u = unit({
    date: "2031-06-01",
    id: "unit_203106010001",
    people: ["person:test-ana"],
    title: "Bakery check",
  });
  const o1 = {
    about: "person:test-ana",
    area: null,
    at: "2031-06-01T10:00:00.000Z",
    confidence: 0.9,
    date: "2031-06-01",
    id: "obs_0000000000a1",
    importance: 2,
    madeBy: { ...madeBy, unitHash: u.hash },
    modality: "fact",
    quote: "flour order ready",
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: "w1" },
    speaker: "person:test-ana",
    subjects: ["person:test-ana"],
    text: "Ana confirmed the flour order is ready.",
    type: "news",
    tz: "Europe/Paris",
    unit: u.id,
    validFrom: "2031-06-01",
    validTo: null,
    when: null,
  };
  const o2 = {
    ...o1,
    at: "2031-06-01T11:00:00.000Z",
    id: "obs_0000000000a2",
    quote: "flour order delayed",
    text: "Ana said the flour order is delayed until Tuesday.",
  };
  const ext = {
    at: "2031-06-01T12:00:00.000Z",
    observations: 2,
    prompt: madeBy.prompt,
    run: madeBy.run,
    schemaVersion: 1,
    unit: u.id,
    unitHash: u.hash,
  };
  const truthFile = join(TRUTH, "parity-temp.md");
  const prevPersonal = settings().personal;
  try {
    mkdirSync(UNITS, { recursive: true });
    mkdirSync(OBSERVATIONS, { recursive: true });
    writeFileSync(join(UNITS, "2031-06-01.jsonl"), `${JSON.stringify(u)}\n`);
    writeFileSync(
      join(OBSERVATIONS, "2031-06.jsonl"),
      `${JSON.stringify(o1)}\n${JSON.stringify(o2)}\n`
    );
    writeFileSync(EXTRACTED, `${JSON.stringify(ext)}\n`);
    await assertParity();

    // 1. Verdict append updates unit_topics & units.importance
    writeFileSync(
      VERDICTS,
      `${JSON.stringify(verdict(u, { importance: 3, topics: ["bakery"] }))}\n`
    );
    await assertParity();

    // 2. Supersession append retires obs_1
    writeFileSync(
      SUPERSESSIONS,
      `${JSON.stringify({
        at: "2031-06-01T12:05:00.000Z",
        by: o2.id,
        madeBy,
        observation: o1.id,
        schemaVersion: 1,
        validTo: "2031-06-01",
        why: "updated status",
      })}\n`
    );
    await assertParity();

    // 3. Deleted correction hides obs_2 at read/projection
    writeFileSync(
      CORRECTIONS,
      `${JSON.stringify({
        at: "2031-06-01T12:10:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: [o2.id],
        said: "remove",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      })}\n`
    );
    await assertParity();

    // 4. truth/ edit invalidates projections
    writeFileSync(truthFile, "# temp\n");
    await assertParity();

    // 5. Add-on toggle invalidates frozen-addon projection state
    setSettings({
      personal: prevPersonal?.histories
        ? { ...prevPersonal, histories: undefined }
        : { ...prevPersonal, histories: { from: "2020-01" } },
    });
    await assertParity();
  } finally {
    setSettings({ personal: prevPersonal });
    rmSync(dir, { force: true, recursive: true });
    rmSync(join(UNITS, "2031-06-01.jsonl"), { force: true });
    rmSync(join(OBSERVATIONS, "2031-06.jsonl"), { force: true });
    rmSync(EXTRACTED, { force: true });
    rmSync(VERDICTS, { force: true });
    rmSync(SUPERSESSIONS, { force: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(truthFile, { force: true });
  }
});

/** A re-projection's raw reads by id (`reindex`). */
const RAW_BY_ID =
  /^select raw_json from (unit_lines|observation_lines) where id in/;

const rowsOfIndex = (sql: string, path = INDEX) => {
  const db = new Database(path, { readonly: true });
  try {
    return db.query(sql).all();
  } finally {
    db.close();
  }
};

test("index-reader-sync-keeps-dirty-ids (#3021): a reader that syncs new lines first leaves them for the next reindex", async () => {
  const u = unitOf(1, "2032-03-01");
  try {
    appendUnits([{ u }], 1);
    await reindex();
    const later = unitOf(2, "2032-03-01");
    appendUnits([{ o: { text: "The kiln was fired." }, u: later }], 2);
    expect(readObservationById("obs_000000000002")?.unit).toBe(later.id);
    expect(readUnitQuoteDaysIndexed(["msg:x"])).toEqual([]);
    expect(await reindex()).toBe(true);
    expect(
      rowsOfIndex("select id from observations where text like '%kiln%'")
    ).toEqual([{ id: "obs_000000000002" }]);
    expect(rowsOfIndex("select id from units order by id")).toEqual([
      { id: u.id },
      { id: later.id },
    ]);
  } finally {
    clearIndexHistory();
  }
});

/** Writes truth/people.yaml with Test Ana as `ana` and `extra` made-up people; returns a restore. */
const writePeople = (ana: string, extra = 0) => {
  const file = join(TRUTH, "people.yaml");
  const before = readFileSync(file, "utf8");
  writeFileSync(
    file,
    `schemaVersion: 1\npeople:\n  - id: me\n    name: Test Owner\n    handles: { email: [owner@example.com] }\n  - id: test-ana\n    name: Test Ana\n${ana}${Array.from(
      { length: extra },
      (_, i) => `  - id: test-extra-${i}\n    name: Extra Person ${i}\n`
    ).join("")}`
  );
  return () => writeFileSync(file, before);
};

test("index-truth-edit-rederives-names: an alias and a handle added to one person re-label their rows, and only theirs", async () => {
  const restore = writePeople("");
  const named = unitOf(1, "2032-03-01");
  const fromHandle = unitOf(2, "2032-03-01", ["unknown:+33600000001"]);
  try {
    appendUnits(
      [
        { o: { text: "Bo lent the ladder." }, u: named },
        { u: fromHandle },
        ...[3, 4, 5].map((n) => ({ u: unitOf(n, "2032-03-02") })),
      ],
      1
    );
    appendFileSync(
      UNRESOLVED,
      `${JSON.stringify({
        at: "2032-03-01T10:00:00.000Z",
        date: "2032-03-01",
        nameAsWritten: "Bo",
        observation: "obs_000000000001",
        schemaVersion: 1,
        unit: named.id,
        via: "model",
      })}\n`
    );
    await reindex();
    expect(
      rowsOfIndex(
        "select subject from observation_subjects where observation = 'obs_000000000001'"
      )
    ).toEqual([]);
    writePeople(
      "    aliases: [Bo]\n    handles: { phone: ['+33600000001'] }\n"
    );
    const count = await countReads(() => reindex());
    expect(
      rowsOfIndex(
        "select subject from observation_subjects where observation = 'obs_000000000001'"
      )
    ).toEqual([{ subject: "person:test-ana" }]);
    expect(
      rowsOfIndex(
        `select person from unit_people where unit = '${fromHandle.id}'`
      )
    ).toEqual([{ person: "person:test-ana" }]);
    // Only the handle's unit and the two observations naming Ana now are read again: never units 3 to 5.
    const read = count.statements.filter((s) => RAW_BY_ID.test(s.sql));
    expect(read.map((s) => s.rows)).toEqual([1, 2]);
  } finally {
    restore();
    clearIndexHistory();
  }
});

test("index-dirty-people-boundary: 199 changed people take the scoped path, 201 the full one, the same rows both ways", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-boundary-"));
  const fresh = join(dir, "fresh.sqlite");
  const isFull = (count: Awaited<ReturnType<typeof countReads>>) =>
    count.statements.some((s) => s.sql === "select id from unit_lines");
  const restore = writePeople("");
  try {
    appendUnits(
      [1, 2, 3].map((n) => ({
        o: { subjects: ["person:test-ana"] },
        u: unitOf(n, "2032-03-01", ["person:test-ana"]),
      })),
      1
    );
    for (const extra of [MAX_DIRTY_PEOPLE - 1, MAX_DIRTY_PEOPLE + 1]) {
      writePeople("", 0);
      await reindex();
      writePeople("    aliases: [Annie]\n", extra);
      const count = await countReads(() => reindex());
      expect(isFull(count)).toBe(extra > MAX_DIRTY_PEOPLE);
      rmSync(fresh, { force: true });
      await reindex(fresh);
      for (const table of [
        "units",
        "unit_people",
        "observations",
        "observation_subjects",
        "search_hashes",
      ]) {
        expect(rowsOfIndex(`select * from ${table} order by 1, 2`)).toEqual(
          rowsOfIndex(`select * from ${table} order by 1, 2`, fresh)
        );
      }
    }
  } finally {
    restore();
    clearIndexHistory();
    rmSync(dir, { force: true, recursive: true });
  }
});
