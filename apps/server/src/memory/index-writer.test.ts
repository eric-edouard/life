import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DAY, MIN } from "../core/clock";
import { EMBEDDER_MODEL, textHashOf } from "../core/embedder";
import { setSettings, settings } from "../core/settings";
import type { Episode } from "../records/episode";
import { madeBy, unit, verdict } from "../test-data/record-fixtures";
import { DECISIONS } from "./decisions/agent-question-lines";
import { episodeTextNow, UNIT_TEXT } from "./index-rows";
import {
  buildIndex,
  readSearchedTexts,
  readStaleness,
  reindex,
} from "./index-writer";
import { MATTER_ICON_PICKS } from "./matters/matter-icons";
import {
  APPOINTMENTS,
  CORRECTIONS,
  EPISODES,
  FACT_CHECK_ANSWERS,
  FILES,
  INDEX,
  OBSERVATIONS,
  PUBLICATIONS,
  UNITS,
} from "./memory-files";
import { TRUTH } from "./read-truth";
import { localDate } from "./zones";

test("the index is stale when indexed memory/ inputs or truth/ change, and ignores non-indexed ledgers like decisions.jsonl", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "life-stale-")), "i.sqlite");
  expect(readStaleness(path)).toBe("index");
  const statusInputs = {
    corrections: [],
    live: new Set<string>(),
    retired: new Map(),
    standing: new Map(),
  };
  const later = new Date(Date.now() + DAY);
  buildIndex([], path, statusInputs, [], later);
  expect(readStaleness(path)).toBeNull();
  const touch = (file: string) => {
    const at = new Date(later.getTime() + MIN);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
    utimesSync(file, at, at);
  };
  const unitFile = join(UNITS, "2026-10-20.jsonl");
  const observationFile = join(OBSERVATIONS, "2026-10-20.jsonl");
  const edit = join(TRUTH, "stale-test.md");
  try {
    touch(unitFile);
    expect(readStaleness(path)).toBeNull();
    // Case index-1-files-self-trigger.
    touch(FILES);
    expect(readStaleness(path)).toBeNull();
    // Card asks/answers and daytime non-indexed ledgers never trigger a full rebuild.
    for (const nonIndexed of [
      DECISIONS,
      PUBLICATIONS,
      APPOINTMENTS,
      MATTER_ICON_PICKS,
    ]) {
      touch(nonIndexed);
      expect(readStaleness(path)).toBeNull();
    }
    // Indexed inputs still trigger `"index"`.
    touch(observationFile);
    expect(readStaleness(path)).toBe("index");
    rmSync(OBSERVATIONS, { force: true, recursive: true });
    expect(readStaleness(path)).toBeNull();
    touch(FACT_CHECK_ANSWERS);
    expect(readStaleness(path)).toBe("index");
    rmSync(FACT_CHECK_ANSWERS, { force: true });
    expect(readStaleness(path)).toBeNull();
    touch(CORRECTIONS);
    expect(readStaleness(path)).toBe("index");
    touch(edit);
    expect(readStaleness(path)).toBe("truth");
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(OBSERVATIONS, { force: true, recursive: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(FACT_CHECK_ANSWERS, { force: true });
    rmSync(DECISIONS, { force: true });
    rmSync(PUBLICATIONS, { force: true });
    rmSync(APPOINTMENTS, { force: true });
    rmSync(MATTER_ICON_PICKS, { force: true });
    rmSync(FILES, { force: true });
    rmSync(edit, { force: true });
  }
});

test("stored search hashes keep the exact ranked text and pre-hash indexes rebuild", async () => {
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
  expect(readStaleness(path)).toBeNull();
  db.run("drop table searched_texts");
  expect(readStaleness(path)).toBe("index");
  db.run("drop table search_hashes");
  expect(readStaleness(path)).toBe("index");
  db.close();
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
    expect(() => db.run("delete from search_index.searched_texts")).toThrow(
      "readonly"
    );
  } finally {
    db.close();
    setSettings({ sources: before });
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
  expect(readStaleness(path)).toBeNull();
  db.run("alter table units drop column items");
  expect(readStaleness(path)).toBe("index");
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
