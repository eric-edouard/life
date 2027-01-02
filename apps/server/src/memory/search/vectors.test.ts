import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import {
  bytesOf,
  EMBEDDER_MODEL,
  embedderAt,
  float16BytesOf,
  float16VectorOf,
  nearestGroups,
  textHashOf,
} from "../../core/embedder";
import { setSettings } from "../../core/settings";
import { VECTORS } from "../store/memory-paths";
import {
  embedderNow,
  embedNew,
  embedQuery,
  readNearest,
  readNearestGroups,
} from "./vectors";

const searched =
  (texts: { at: string; hash?: string; text: string }[], whole = false) =>
  (db: Database) => {
    db.run("create temp table searched (at text, hash text, text text)");
    const insert = db.prepare("insert into searched values (?, ?, ?)");
    for (const row of texts) {
      insert.run(
        row.at,
        row.hash ?? textHashOf(EMBEDDER_MODEL, row.text),
        row.text
      );
    }
    return whole;
  };

beforeEach(() => {
  rmSync(VECTORS, { force: true });
});

test("with no embedder, or one down, search says it ranks by words alone", async () => {
  expect(await embedQuery("window", null)).toEqual({
    note: "(by words only: local semantic search is off)",
  });
  expect(
    (await embedQuery("window", embedderAt("http://127.0.0.1:1"))).note
  ).toStartWith("(by words only: the embedder is down");
});

test("embedderNow works when Voice is off and respects search.semanticModel", () => {
  try {
    setSettings({ search: null, sources: ["mail"] });
    expect(embedderNow()).not.toBeNull();
    setSettings({ search: { semanticModel: false }, sources: ["mail"] });
    expect(embedderNow()).toBeNull();
    setSettings({ search: { semanticModel: true }, sources: [] });
    expect(embedderNow()).not.toBeNull();
  } finally {
    setSettings({ search: null, sources: null });
  }
});

test("a hung embedder costs a search its query timeout, not the batch's 120 s", async () => {
  const hung = Bun.serve({
    fetch: () =>
      new Promise<Response>(() => {
        // intentionally unresolved
      }),
    port: 0,
  });
  try {
    const started = performance.now();
    expect(await embedQuery("window", embedderAt(hung.url.href, 50))).toEqual({
      note: "(by words only: the embedder did not answer in time)",
    });
    expect(performance.now() - started).toBeLessThan(2000);
  } finally {
    await hung.stop(true);
  }
});

test("embedding caps a tick at 256 missing texts and reselects newest arrivals", async () => {
  const texts = Array.from({ length: 300 }, (_, i) => ({
    at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
    text: `old text ${i}`,
  }));
  const asked: string[] = [];
  const embedder = {
    embed: (part: string[]) => {
      asked.push(...part);
      return Promise.resolve(part.map(() => [3, 4]));
    },
    model: EMBEDDER_MODEL,
  };
  expect(await embedNew(embedder, searched(texts))).toBe(256);
  expect(asked[0]).toBe("old text 299");
  expect(asked).not.toContain("old text 0");
  asked.length = 0;
  expect(
    await embedNew(
      embedder,
      searched([...texts, { at: "2026-02-01", text: "new arrival" }])
    )
  ).toBe(45);
  expect(asked[0]).toBe("new arrival");
  expect(
    readNearest([3, 4], () => [
      { hash: textHashOf(EMBEDDER_MODEL, "old text 0"), id: "old" },
    ])
  ).toEqual(["old"]);
  const db = new Database(VECTORS);
  const row = db
    .query<{ vector: Uint8Array; partition: number }, []>(
      "select vector, partition from vectors limit 1"
    )
    .get();
  if (!row) {
    throw new Error("missing stored vector");
  }
  expect(row.vector.byteLength).toBe(4);
  expect([...float16VectorOf(row.vector)]).toEqual([
    Math.f16round(0.6),
    Math.f16round(0.8),
  ]);
  expect(row.partition).toBe(0);
  expect(
    db.query<{ user_version: number }, []>("pragma user_version").get()
      ?.user_version
  ).toBe(3);
  db.close();
});

test("failed embeddings publish no rows and can resume with the same hash", async () => {
  const texts = [{ at: "2026-01-01", text: "retry this" }];
  await expect(
    embedNew(
      {
        embed: () => Promise.reject(new Error("refused")),
        model: EMBEDDER_MODEL,
      },
      searched(texts)
    )
  ).rejects.toThrow("refused");
  expect(readNearest([1, 0], () => [{ id: "x", text: "retry this" }])).toEqual(
    []
  );
  expect(
    await embedNew(
      { embed: () => Promise.resolve([[2, 0]]), model: EMBEDDER_MODEL },
      searched(texts)
    )
  ).toBe(1);
});

test("partitioned float16 vectors rank across partitions and prune removed hashes", async () => {
  mkdirSync(dirname(VECTORS), { recursive: true });
  const db = new Database(VECTORS);
  db.run(
    "create table vectors (hash text primary key, vector blob not null, partition integer not null)"
  );
  db.run("pragma user_version = 2");
  const insert = db.prepare("insert into vectors values (?, ?, ?)");
  const unit = float16BytesOf([0.6, 0.8]);
  db.transaction(() => {
    for (let i = 0; i < 4100; i += 1) {
      insert.run(
        textHashOf(EMBEDDER_MODEL, `text ${i}`),
        unit,
        Math.floor(i / 4096)
      );
    }
  })();
  db.close();
  const items = [
    { id: "a", text: "text 0" },
    { id: "b", text: "text 4099" },
  ];
  expect(readNearest([3, 4], () => items)).toEqual(["a", "b"]);
  await embedNew(
    { embed: () => Promise.resolve([[1, 0]]), model: EMBEDDER_MODEL },
    searched([{ at: "2026-01-01", text: "added" }])
  );
  const afterAdd = new Database(VECTORS);
  expect(
    afterAdd
      .query<{ n: number }, []>(
        "select count(*) n from vectors where partition = 1"
      )
      .get()?.n
  ).toBe(5);
  afterAdd.close();
  await embedNew(
    { embed: () => Promise.resolve([]), model: EMBEDDER_MODEL },
    searched([{ at: "2026-01-01", text: "text 4099" }], true)
  );
  expect(readNearest([3, 4], () => items)).toEqual(["b"]);
});

test("nearest merges only bounded top scores across partitions and preserves the threshold", () => {
  const items = Array.from(
    { length: 9000 },
    (_, i) => [String(i), new Float32Array([i + 1, 9000 - i])] as const
  );
  const wanted = items
    .map(([id, v]) => [id, (v[0] ?? 0) / Math.hypot(...v)] as const)
    .filter(([, score]) => score >= 0.25)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 200)
    .map(([id]) => id);
  expect(
    nearestGroups(
      [1, 0],
      items.map(([id, v]) => [[[0, id]], v]),
      1
    )
  ).toEqual([wanted]);
  expect(
    nearestGroups([1, 0], [[[[0, "opposite"]], new Float32Array([-1, 0])]], 1)
  ).toEqual([[]]);
});

test("an embedded backlog loads only the newly arrived text, once for duplicate hashes", async () => {
  mkdirSync(dirname(VECTORS), { recursive: true });
  const db = new Database(VECTORS);
  db.run(
    "create table vectors (hash text primary key, vector blob not null, partition integer not null)"
  );
  db.run("pragma user_version = 2");
  const insert = db.prepare("insert into vectors values (?, ?, 0)");
  db.transaction(() => {
    for (let i = 0; i < 5000; i += 1) {
      insert.run(`known${i}`, float16BytesOf([1, 0]));
    }
  })();
  db.close();
  const asked: string[] = [];
  const read = (cache: Database) => {
    cache.run("create temp table corpus (at text, hash text, body text)");
    const row = cache.prepare("insert into corpus values (?, ?, ?)");
    cache.transaction(() => {
      for (let i = 0; i < 5000; i += 1) {
        row.run("2020-01-01", `known${i}`, "backlog");
      }
      row.run("2026-01-01", "arrival", "arrival");
      row.run("2025-01-01", "arrival", "arrival");
    })();
    // Reading a known body raises in SQLite, so loading the embedded backlog fails the test.
    cache.run(
      "create temp view searched as select at, hash, case when hash like 'known%' then json('not JSON') else body end as text from corpus"
    );
    return true;
  };
  expect(
    await embedNew(
      {
        embed: (texts) => {
          asked.push(...texts);
          return Promise.resolve(texts.map(() => [1, 0]));
        },
        model: EMBEDDER_MODEL,
      },
      read
    )
  ).toBe(1);
  expect(asked[0]).toBe("arrival");
  expect(asked.filter((t) => t === "arrival")).toHaveLength(1);
  expect(asked).not.toContain("backlog");
});

test("one scan ranks each section independently, including shared hashes", async () => {
  const vectors = [
    [1, 0],
    [0.8, 0.6],
    [-1, 0],
  ];
  await embedNew(
    { embed: () => Promise.resolve(vectors), model: EMBEDDER_MODEL },
    searched(
      vectors.map((_, i) => ({ at: `2026-01-0${3 - i}`, text: String(i) }))
    )
  );
  const groups = {
    episodes: [
      { id: "episode", text: "0" },
      { id: "unit", text: "1" },
    ],
    none: [],
    passages: [
      { id: "chat", text: "1" },
      { id: "mail", text: "0" },
      { id: "opposite", text: "2" },
    ],
  };
  expect(readNearestGroups([1, 0], groups)).toEqual({
    episodes: readNearest([1, 0], () => groups.episodes),
    none: [],
    passages: readNearest([1, 0], () => groups.passages),
  });
  expect(readNearestGroups([1, 0], groups)).toEqual({
    episodes: ["episode", "unit"],
    none: [],
    passages: ["mail", "chat"],
  });
});

test("equal scores keep stored order even when lookup keys arrive reversed", async () => {
  await embedNew(
    {
      embed: () =>
        Promise.resolve([
          [1, 0],
          [1, 0],
        ]),
      model: EMBEDDER_MODEL,
    },
    searched([
      { at: "2026-01-02", text: "first" },
      { at: "2026-01-01", text: "second" },
    ])
  );
  const items = [
    { id: "b", text: "second" },
    { id: "a", text: "first" },
  ];
  expect(readNearest([1, 0], () => items)).toEqual(["a", "b"]);
});

test("vector-lookup-boundary: ordered lookups and partition scans rank the same hits", async () => {
  const vectors = [
    [1, 0],
    [0.8, 0.6],
  ];
  await embedNew(
    { embed: () => Promise.resolve(vectors), model: EMBEDDER_MODEL },
    searched(
      vectors.map((_, i) => ({ at: `2026-01-0${2 - i}`, text: String(i) }))
    )
  );
  const found = [
    { id: "b", text: "1" },
    { id: "a", text: "0" },
  ];
  const unknown = Array.from({ length: 29_999 }, (_, i) => ({
    hash: `unknown${i}`,
    id: `u${i}`,
  }));
  expect(readNearest([1, 0], () => found)).toEqual(["a", "b"]);
  // Two known hashes bring the sets to the lookup limit and one past it.
  const atLimit = [...unknown.slice(1), ...found];
  expect(readNearest([1, 0], () => atLimit)).toStrictEqual(["a", "b"]);
  expect(readNearest([1, 0], () => [...unknown, ...found])).toEqual(["a", "b"]);
});

test("float32 vectors kept by v0.10 and older become float16 in place, asking no model", async () => {
  mkdirSync(dirname(VECTORS), { recursive: true });
  const unit = Array.from({ length: 768 }, (_, i) =>
    i < 2 ? Math.SQRT1_2 : 0
  );
  const db = new Database(VECTORS);
  db.run(
    "create table vectors (hash text primary key, vector blob not null, partition integer not null)"
  );
  // A later version stamped its format on a store still holding float32 rows.
  db.run("pragma user_version = 2");
  const insert = db.prepare("insert into vectors values (?, ?, 0)");
  db.transaction(() => {
    for (let i = 0; i < 4100; i += 1) {
      insert.run(textHashOf(EMBEDDER_MODEL, `old ${i}`), bytesOf(unit));
    }
  })();
  // Already float16: a row of a later version, or of a conversion cut short.
  insert.run(textHashOf(EMBEDDER_MODEL, "new"), float16BytesOf(unit));
  db.close();
  const embedder = {
    embed: () => Promise.reject(new Error("no model is asked")),
    model: EMBEDDER_MODEL,
  };
  const texts = searched([
    { at: "2026-01-01", text: "old 4099" },
    { at: "2026-01-02", text: "new" },
  ]);
  expect(await embedNew(embedder, texts)).toBe(0);
  expect(await embedNew(embedder, texts)).toBe(0);
  const after = new Database(VECTORS);
  expect(
    after
      .query(
        "select count(*) as n, count(distinct vector) as kinds from vectors"
      )
      .get()
  ).toEqual({ kinds: 1, n: 4101 });
  after.close();
  expect(
    readNearest(unit, () => [
      { id: "old", text: "old 4099" },
      { id: "new", text: "new" },
    ]).toSorted()
  ).toEqual(["new", "old"]);
});

test("query and passage embeddings get context without credentials", async () => {
  const asked: string[] = [];
  const embedder = {
    embed: (part: string[]) => {
      asked.push(...part);
      return Promise.resolve(part.map(() => [3, 4]));
    },
    model: EMBEDDER_MODEL,
  };
  await embedQuery("find cabin\nDoor code: 8271", embedder);
  await embedNew(
    embedder,
    searched([
      { at: "2026-02-01", text: "cabin\nDB_PASSWORD=synthetic-example" },
    ])
  );
  expect(asked).toHaveLength(2);
  expect(asked[0]).toContain("find cabin");
  expect(asked[1]).toContain("cabin");
  expect(asked.join(" ")).not.toContain("8271");
  expect(asked.join(" ")).not.toContain("synthetic-example");
});
