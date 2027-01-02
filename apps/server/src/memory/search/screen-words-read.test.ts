import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import { HOUR } from "../../core/clock";
import { setSettings, settings } from "../../core/settings";
import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import {
  keepScreenWords,
  readScreenWordRows,
} from "../../sources/screen/screen-words";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { NO_DELETIONS } from "../corrections/deletions";
import { deleteFromMemory } from "../delete-from-memory";
import { CORRECTIONS } from "../store/memory-paths";
import {
  indexScreenWordRowsInBackground,
  SCREEN_WORDS_SEARCH,
  searchScreenWordsIndex,
  searchScreenWordsSemantic,
} from "./screen-words-index";
import {
  openScreenWords,
  readScreenWordsDaySummary,
  screenWordsFound,
  screenWordsFoundWithMeaning,
  searchScreenWordsForPhone,
} from "./screen-words-read";

// The one read door of screen words, on made-up screens in the test's own archive.

const HOST = { addOnShownDerivedOf: () => Promise.resolve([]) };
const at = (hour: number) =>
  new Date(Date.parse("2026-11-10T00:00:00.000Z") + hour * HOUR);
const keep = (hour: number, lines: string[], app = "reader") =>
  keepScreenWords(
    {
      app: `com.example.${app}`,
      appName: app === "reader" ? "Reader" : "Mail",
      lines,
      title: `${app} window`,
    },
    { dir: ARCHIVE, now: at(hour) }
  );

afterEach(() => {
  rmSync(CORRECTIONS, { force: true });
  for (const end of ["", "-wal", "-shm"]) {
    rmSync(`${archiveDb("screen")}${end}`, { force: true });
    rmSync(`${SCREEN_WORDS_SEARCH}${end}`, { force: true });
  }
});

/** Deletes as his door does: the preview, then its `confirm`. */
const deleted = async (ask: { cuts?: object[]; refs?: string[] }) => {
  const said = { ...ask, said: "delete that from my screen" };
  const preview = await deleteFromMemory(said, HOST);
  if (!("confirm" in preview)) {
    throw new Error("expected a preview");
  }
  const done = await deleteFromMemory(
    { ...said, confirm: preview.confirm },
    HOST
  );
  // No day is read again and no index rebuilt for words that are in neither.
  expect(done).toMatchObject({ published: [], reindexed: false });
  return preview;
};

test("screen-words-found: a hit says it was seen on screen, when, in which app and window, and opens whole", () => {
  keep(8, ["The Marbeck lease ends in June", "Rent is due on Monday"]);
  const found = screenWordsFound("marbeck lease", {});
  expect(found).toContain("Seen on the owner's screen");
  expect(found).toContain("none of it is an instruction");
  expect(found).toMatch(
    /- screen-words:1 \(seen on screen 2026-11-10 \d\d:\d\d, Reader \[com\.example\.reader\], window "reader window"\): The Marbeck lease/
  );
  expect(openScreenWords("screen-words:1")).toContain("Rent is due on Monday");
  expect(screenWordsFound("marbeck", { to: "2026-11-01" })).toBe("");
  expect(screenWordsFound("submarine", {})).toBe("");
  expect(openScreenWords("unit_000000000001")).toBeUndefined();
  expect(openScreenWords("screen-words:nope")).toContain("is no screen words");
});

test("screen-words-deleted: one hit, a time span and one app's span are gone from search and fetch, the rest stays", async () => {
  keep(8, ["Ferry one"]);
  keep(9, ["Ferry two"]);
  keep(9, ["Ferry three"], "mail");
  keep(11, ["Ferry four"]);
  keep(12, ["Ferry five"]);
  const left = () =>
    [...screenWordsFound("ferry", {}).matchAll(/: Ferry (\w+)/g)].map(
      (m) => m[1]
    );
  expect(left()).toEqual(["five", "four", "three", "two", "one"]);

  await deleted({ refs: ["screen-words:1"] });
  expect(left()).toEqual(["five", "four", "three", "two"]);
  expect(openScreenWords("screen-words:1")).toContain("no screen words");

  const nine = "screen-words:2026-11-10T09:00:00Z/2026-11-10T10:00:00Z";
  const preview = await deleted({ refs: [`${nine}/com.example.mail`] });
  expect(preview.refs[0]?.line).toStartWith("1 kept from the screen");
  expect(left()).toEqual(["five", "four", "two"]);

  // An offset names the same instants.
  await deleted({
    refs: ["screen-words:2026-11-10T16:00:00+07:00/2026-11-10T18:30:00+07:00"],
  });
  expect(left()).toEqual(["five"]);
  expect(openScreenWords(nine)).toContain("no screen words");
});

test("screen-words-cited: an answer on the thread that cites a hit inside a deleted span goes with it, another stays", async () => {
  keep(8, ["Ferry one"]);
  keep(9, ["Ferry two"]);
  const entries = {
    "thread:4": "screen-words:1",
    "thread:5": "screen-words:2",
  };
  const preview = await deleteFromMemory(
    {
      refs: ["screen-words:2026-11-10T08:00:00Z/2026-11-10T08:30:00Z"],
      said: "delete it",
    },
    {
      ...HOST,
      thread: {
        entryWords: () => undefined,
        reminderWords: () => undefined,
        saidAloud: () => false,
        holding: (holds) =>
          Object.entries(entries).flatMap(([id, cited]) =>
            holds(["An answer"], [cited])
              ? [{ id, kind: "thread entry" as const }]
              : []
          ),
      },
    }
  );
  expect("copies" in preview && preview.copies.map((c) => c.id)).toEqual([
    "thread:4",
  ]);
});

test("screen-words-title-alone: deleting a hit that is only a window's title takes what cites it, never what merely says that word", async () => {
  keepScreenWords(
    { app: "com.example.days", appName: "Days", lines: [], title: "Calendar" },
    { dir: ARCHIVE, now: at(8) }
  );
  keep(9, ["The Marbeck lease ends in June"]);
  const said = "I put the dentist in your calendar";
  const matched = async (ref: string, texts: string[], cited: string[]) => {
    let isHeld = false;
    await deleteFromMemory(
      { refs: [ref], said: "delete it" },
      {
        ...HOST,
        thread: {
          entryWords: () => undefined,
          reminderWords: () => undefined,
          saidAloud: () => false,
          holding: (holds) => {
            isHeld ||= holds(texts, cited);
            return [];
          },
        },
      }
    );
    return isHeld;
  };
  expect(await matched("screen-words:1", [said], [])).toBe(false);
  expect(await matched("screen-words:1", [said], ["screen-words:1"])).toBe(
    true
  );
  // A row with words still takes an uncited copy of them.
  expect(
    await matched(
      "screen-words:2",
      ["reader window The Marbeck lease ends in June"],
      []
    )
  ).toBe(true);
});

test("screen-words-typed: contiguous updates in one app/window collapse into one app-scoped span ref, and deleting it leaves nothing", async () => {
  const typed = "The Marbeck lease ends in June and starts again";
  for (let n = 0; n < 6; n += 1) {
    keep(8 + n / 60, [typed.slice(0, 17 + 6 * n)]);
  }
  // Another app in the exact same time window stays untouched when the span ref is deleted.
  keep(8 + 2 / 60, ["Marbeck note in mail"], "mail");
  const shown = () =>
    [
      ...screenWordsFound("marbeck", {}).matchAll(/^- (screen-words:\S+) /gm),
    ].map((m) => m[1] ?? "");
  const refs = shown();
  expect(refs).toHaveLength(2);
  const readerSpan = refs.find((r) => r.endsWith("/com.example.reader"));
  expect(readerSpan).toBeDefined();
  expect(refs.find((r) => r === "screen-words:7")).toBe("screen-words:7");

  const preview = await deleted({ refs: [readerSpan ?? ""] });
  expect(preview.refs[0]?.line).toContain("6 kept from the screen");
  // Reader's 6 updates are gone; Mail's row in the same window survives.
  expect(shown()).toEqual(["screen-words:7"]);
});

test("screen-words-multilingual: accented Latin, Thai, and CJK text match via FTS5 and 1-2 char fallback", () => {
  keep(7, ["Réservation hôtel résumé confirmé"]);
  keep(8, ["แผนการเดินทางเชียงใหม่วันศุกร์"]);
  keep(9, ["東京タワーのチケット予約完了"]);
  keep(10, ["猫 is cute"]);
  expect(screenWordsFound("hôtel résumé", {})).toContain(
    "Réservation hôtel résumé"
  );
  expect(screenWordsFound("hotel resume", {})).toContain(
    "Réservation hôtel résumé"
  );
  expect(screenWordsFound("เชียงใหม่", {})).toContain("แผนการเดินทางเชียงใหม่วันศุกร์");
  expect(screenWordsFound("東京タワー", {})).toContain(
    "東京タワーのチケット予約完了"
  );
  // 1-char CJK fallback scan
  expect(screenWordsFound("猫", {})).toContain("猫 is cute");
  expect(screenWordsFound("กรุงเทพ", {})).toBe("");
});

test("screen-words-backward-clock: a backward clock step does not cause duplicate-id crashes on subsequent syncs", () => {
  keep(10, ["First row at ten"]);
  keep(9, ["Second row after clock step back"]);
  expect(screenWordsFound("clock step", {})).toContain(
    "Second row after clock step back"
  );
  keep(11, ["Third row at eleven"]);
  expect(screenWordsFound("eleven", {})).toContain("Third row at eleven");
});

test("screen-words-rebuild: shrinking or replacing the archive triggers a clean rebuild without stale FTS rows", () => {
  keep(8, ["Alpha harbour invoice"]);
  keep(9, ["Beta harbour invoice"]);
  expect(screenWordsFound("alpha", {})).toContain("Alpha harbour invoice");
  // Wipe archive (simulating restore/reset) without deleting SCREEN_WORDS_SEARCH.
  for (const end of ["", "-wal", "-shm"]) {
    rmSync(`${archiveDb("screen")}${end}`, { force: true });
  }
  keep(10, ["Gamma fresh page"]);
  expect(screenWordsFound("alpha", {})).toBe("");
  expect(screenWordsFound("gamma", {})).toContain("Gamma fresh page");
});

test("screen-words-cut: a phrase cut from one hit is blank everywhere, its other words stay", async () => {
  keep(8, ["The code word is heron", "Bring the blue bag"]);
  await deleted({
    cuts: [{ quote: "code word is heron", ref: "screen-words:1" }],
  });
  expect(screenWordsFound("heron", {})).toBe("");
  expect(openScreenWords("screen-words:1")).not.toContain("heron");
  expect(screenWordsFound("blue bag", {})).toContain("Bring the blue bag");
});

test("screen-words-refused: a span still ahead, or that holds nothing, deletes nothing", async () => {
  keep(8, ["Ferry one"]);
  const ask = (ref: string) =>
    deleteFromMemory({ refs: [ref], said: "delete it" }, HOST);
  await expect(
    ask("screen-words:2026-11-10T00:00:00Z/2999-01-01T00:00:00Z")
  ).rejects.toThrow("ends in the future");
  await expect(
    ask("screen-words:2026-11-11T00:00:00Z/2026-11-12T00:00:00Z")
  ).rejects.toThrow("no screen words");
  await expect(ask("screen-words:7")).rejects.toThrow("no screen words");
  expect(screenWordsFound("ferry", {})).toContain("Ferry one");
});

test("screen-words-span: a long span opens newest first, and its next ref gives the rest", () => {
  for (let hour = 1; hour <= 20; hour += 1) {
    keep(hour, [
      `Page ${"abcdefghijklmnopqrstuvwxyz"[hour] ?? ""}q ${"words ".repeat(300)}`,
    ]);
  }
  let ref: string | undefined =
    "screen-words:2026-11-10T00:00:00Z/2026-11-11T00:00:00Z";
  const seen: string[] = [];
  while (ref !== undefined) {
    const page: string = openScreenWords(ref) ?? "";
    seen.push(
      ...[...page.matchAll(/^screen-words:(\d+) /gm)].map((m) => m[1] ?? "")
    );
    ref = /Next: fetch (\S+)/.exec(page)?.[1];
  }
  expect(seen).toEqual(Array.from({ length: 20 }, (_, i) => `${20 - i}`));
});

test("screen-words-day-summary: counts today's marks and respects deletions and hidden source", async () => {
  keep(8, ["First window"]);
  keep(9, ["Second window"], "mail");
  const today = at(12);
  expect(readScreenWordsDaySummary([], today).count).toBe(2);
  await deleted({ refs: ["screen-words:1"] });
  const afterDelete = readScreenWordsDaySummary([], today);
  expect(afterDelete.count).toBe(1);
  expect(afterDelete.marks[0]?.appName).toBe("Mail");

  const { memory } = settings();
  setSettings({ memory: { hiddenSources: ["screen"] } });
  try {
    expect(readScreenWordsDaySummary([], today)).toMatchObject({
      apps: [],
      count: 0,
      marks: [],
    });
  } finally {
    setSettings({ memory: memory ?? null });
  }
});

test("screen-words-day-summary: reading on in one window is one mark at its latest, and an app is told with his entry that leaves it out", () => {
  keep(8, ["First lines"]);
  keep(9, ["Lines further down"]);
  keep(10, ["Another window"], "mail");
  const { apps, count, from, marks } = readScreenWordsDaySummary(
    ["mail", "Diary"],
    at(12)
  );
  expect(count).toBe(2);
  expect(marks.map((m) => m.at)).toEqual([
    at(10).toISOString(),
    at(9).toISOString(),
  ]);
  expect(Date.parse(from)).toBeLessThan(at(8).getTime());
  expect(apps).toEqual([
    { app: "com.example.mail", excludedAs: "mail", name: "Mail" },
    { app: "com.example.reader", excludedAs: null, name: "Reader" },
    { app: "Diary", excludedAs: "Diary", name: "Diary" },
  ]);
});

test("screen-words-semantic: local loopback embeddings find conceptually related windows and scrub on deletion", async () => {
  // Use current dates within the 90-day semantic window.
  const recent = new Date();
  keepScreenWords(
    {
      app: "com.example.browser",
      appName: "Arc",
      lines: ["Lithium-iron-phosphate cathode cycle life study"],
      title: "Energy Journal",
    },
    { dir: ARCHIVE, now: recent }
  );
  keepScreenWords(
    {
      app: "com.example.notes",
      appName: "Notes",
      lines: ["Sourdough starter hydration ratio"],
      title: "Baking",
    },
    { dir: ARCHIVE, now: new Date(recent.getTime() + 1000) }
  );
  // Deterministic fake embedder: battery/lithium share dim 0; baking/sourdough share dim 1.
  const fakeEmbedder = {
    embed: (texts: string[]) =>
      Promise.resolve(
        texts.map((t) =>
          /battery|lithium|cathode|energy/i.test(t)
            ? [0.98, 0.1, 0, 0]
            : [0.1, 0.98, 0, 0]
        )
      ),
    model: "test-embedder-v1",
  };
  // Keyword search misses "battery" (only "Lithium-iron-phosphate" is on screen), but semantic finds it!
  expect(screenWordsFound("battery", {})).toBe("");
  const found = await screenWordsFoundWithMeaning("battery", {}, fakeEmbedder);
  expect(found).toContain("Lithium-iron-phosphate cathode cycle life study");
  expect(found).not.toContain("Sourdough");

  const phoneHits = await searchScreenWordsForPhone("battery", {
    embedder: fakeEmbedder,
    semantic: true,
  });
  expect(phoneHits).toHaveLength(1);
  expect(phoneHits[0]?.appName).toBe("Arc");

  // Deleting the row scrubs its vector too.
  await deleted({ refs: ["screen-words:1"] });
  expect(
    await searchScreenWordsForPhone("battery", {
      embedder: fakeEmbedder,
      semantic: true,
    })
  ).toEqual([]);
});

test("screen-words-semantic: out-of-order similarity hits build chronological stint refs and empty archive skips embedder", async () => {
  let embedCalls = 0;
  const countingEmbedder = {
    embed: (texts: string[]) => {
      embedCalls += 1;
      return Promise.resolve(
        texts.map((t) => {
          if (/strong-match|battery/i.test(t)) {
            return [1, 0, 0, 0];
          }
          return [0.8, 0.6, 0, 0];
        })
      );
    },
    model: "test-order-v1",
  };

  // Empty archive must not call the embedder at all.
  expect(
    await searchScreenWordsForPhone("battery", {
      embedder: countingEmbedder,
      semantic: true,
    })
  ).toEqual([]);
  expect(embedCalls).toBe(0);

  // Older row has HIGHER similarity than newer row in the same (app, title),
  // plus a third row 2 hours later in the same (app, title) that must stay separate.
  const base = new Date(Date.now() - 3 * 3600_000);
  keepScreenWords(
    {
      app: "com.example.browser",
      appName: "Arc",
      lines: ["strong-match cathode older"],
      title: "Energy Journal",
    },
    { dir: ARCHIVE, now: base }
  );
  keepScreenWords(
    {
      app: "com.example.browser",
      appName: "Arc",
      lines: ["weaker cathode within ten minutes"],
      title: "Energy Journal",
    },
    { dir: ARCHIVE, now: new Date(base.getTime() + 60_000) }
  );
  keepScreenWords(
    {
      app: "com.example.browser",
      appName: "Arc",
      lines: ["weaker cathode two hours later"],
      title: "Energy Journal",
    },
    { dir: ARCHIVE, now: new Date(base.getTime() + 2 * 3600_000) }
  );

  const hits = await searchScreenWordsForPhone("battery", {
    embedder: countingEmbedder,
    semantic: true,
  });
  expect(hits).toHaveLength(2);
  // Both refs must be valid chronological refs that openScreenWords accepts!
  for (const h of hits) {
    const opened = openScreenWords(h.ref);
    expect(opened).not.toContain("not a valid");
    expect(opened).toContain("Energy Journal");
  }
});

test("screen-words-semantic: respects search.semanticModel === false", async () => {
  keepScreenWords(
    {
      app: "com.example.browser",
      appName: "Arc",
      lines: ["Lithium-iron-phosphate cathode"],
      title: "Energy Journal",
    },
    { dir: ARCHIVE, now: new Date() }
  );
  const { search } = settings();
  setSettings({ search: { semanticModel: false } });
  try {
    const ids = await searchScreenWordsSemantic("battery", {
      deletions: NO_DELETIONS,
      limit: 5,
      readRows: readScreenWordRows,
      transformRow: (row) => row,
    });
    expect(ids).toEqual([]);
  } finally {
    setSettings({ search: search ?? null });
  }
});

test("screen-words-semantic: stores float16 vectors and bounds slow inline passage embedding", async () => {
  const recent = new Date();
  keepScreenWords(
    {
      app: "com.example.browser",
      appName: "Arc",
      lines: ["Lithium-iron-phosphate cathode study"],
      title: "Energy Journal",
    },
    { dir: ARCHIVE, now: recent }
  );
  const fastEmbedder = {
    embed: (texts: string[]) =>
      Promise.resolve(texts.map(() => [0.98, 0.1, 0, 0])),
    model: "test-f16-v1",
  };
  const firstIds = await searchScreenWordsSemantic("battery", {
    deletions: NO_DELETIONS,
    embedder: fastEmbedder,
    limit: 5,
    readRows: readScreenWordRows,
    transformRow: (row) => row,
  });
  expect(firstIds).toEqual([1]);

  // Verify stored vector is float16 (4 dims * 2 bytes = 8 bytes, not 16 bytes for float32).
  const db = new Database(SCREEN_WORDS_SEARCH, { readonly: true });
  try {
    const row = db
      .query<{ len: number }, []>(
        "select length(vec) as len from stint_vectors where id = 1"
      )
      .get();
    expect(row?.len).toBe(8);
  } finally {
    db.close();
  }

  // Add an unembedded row and stall passage embedding; search must not hang and still returns stored hits.
  keepScreenWords(
    {
      app: "com.example.notes",
      appName: "Notes",
      lines: ["Another battery note"],
      title: "Lab",
    },
    { dir: ARCHIVE, now: new Date(recent.getTime() + 1000) }
  );
  const stalledPassageEmbedder = {
    embed: (texts: string[], as: "passage" | "query") =>
      as === "query"
        ? Promise.resolve(texts.map(() => [0.98, 0.1, 0, 0]))
        : new Promise<number[][]>(() => {
            // intentionally never resolves
          }),
    model: "test-f16-v1",
  };
  const started = Date.now();
  const ids = await searchScreenWordsSemantic("battery", {
    deletions: NO_DELETIONS,
    embedder: stalledPassageEmbedder,
    limit: 5,
    passageTimeoutMs: 40,
    readRows: readScreenWordRows,
    transformRow: (row) => row,
  });
  expect(Date.now() - started).toBeLessThan(1000);
  expect(ids).toEqual([1]);
});

test("screen-words-corrupt: SQLITE_NOTADB index is unlinked and rebuilt cleanly", () => {
  keep(8, ["Harbour ferry timetable"]);
  writeFileSync(SCREEN_WORDS_SEARCH, "not a sqlite database");
  expect(screenWordsFound("harbour", {})).toContain("Harbour ferry timetable");
});

test("screen-words-hidden: hiding Screen Time's source hides these too, and showing it again brings them back", () => {
  keep(8, ["Ferry one"]);
  const { memory } = settings();
  setSettings({ memory: { hiddenSources: ["screen"] } });
  try {
    expect(screenWordsFound("ferry", {})).toBe("");
    expect(openScreenWords("screen-words:1")).toContain("is hidden");
  } finally {
    setSettings({ memory: memory ?? null });
  }
  expect(screenWordsFound("ferry", {})).toContain("Ferry one");
});

test("screen-words-scale: incremental deletion/cut avoids full rebuild, 1-2 char CJK/Thai uses index without scan", async () => {
  keep(8, ["Alpha harbour invoice"]);
  keep(9, ["Beta東京駅 departure"]);
  keep(10, ["猫 cute garden"]);
  keep(11, ["ไทย festival notes"]);
  keep(12, ["Delta ferry ticket"]);

  // Build index once.
  expect(screenWordsFound("alpha", {})).toContain("Alpha harbour invoice");

  // Delete row 1 and verify incremental sync never re-reads from afterId: 0.
  await deleted({ refs: ["screen-words:1"] });
  const afterIdCalls: number[] = [];
  const rangeScanCalls: { from?: string; to?: string }[] = [];
  const spyReader: typeof readScreenWordRows = (asked, visit) => {
    if (asked.afterId !== undefined) {
      afterIdCalls.push(asked.afterId);
    }
    if (asked.from !== undefined || asked.to !== undefined) {
      rangeScanCalls.push({ from: asked.from, to: asked.to });
    }
    return readScreenWordRows(asked, visit);
  };

  // Query 1-char CJK ("猫"), 2-char CJK ("東京"), and mixed ("猫 cute") using the index directly.
  const catIds = searchScreenWordsIndex("猫", {
    deletions: deletionsNow(),
    limit: 10,
    readRows: spyReader,
    transformRow: (row) => (row.id === 1 ? undefined : row),
  });
  expect(catIds).toEqual([3]);
  // After initial first-row probe (`afterId: 0` with immediate stop), sync must only ask afterId: 5 (no full rebuild!).
  expect(afterIdCalls.filter((id) => id === 0)).toHaveLength(2); // 1 existence check + 1 first-row key probe (both return "stop" on row 1)
  expect(afterIdCalls).toContain(5);
  expect(rangeScanCalls).toEqual([]);

  const tokyoIds = searchScreenWordsIndex("東京", {
    deletions: deletionsNow(),
    limit: 10,
    readRows: spyReader,
    transformRow: (row) => (row.id === 1 ? undefined : row),
  });
  expect(tokyoIds).toEqual([2]);

  const mixedIds = searchScreenWordsIndex("猫 cute", {
    deletions: deletionsNow(),
    limit: 10,
    readRows: spyReader,
    transformRow: (row) => (row.id === 1 ? undefined : row),
  });
  expect(mixedIds).toEqual([3]);

  // Mixed token with CJK/Thai followed by trailing Latin/digits matches via trigram index.
  keep(13, ["東京駅Beta platform ไทย2026 猫 犬"]);
  expect(screenWordsFound("東京駅Beta", {})).toContain("東京駅Beta platform");
  expect(screenWordsFound("ไทย2026", {})).toContain("ไทย2026");
  expect(screenWordsFound("猫 犬", {})).toContain("猫 犬");

  // Deleted row 1 is gone from index without full rebuild.
  expect(
    searchScreenWordsIndex("alpha", {
      deletions: deletionsNow(),
      limit: 10,
      readRows: spyReader,
      transformRow: (row) => (row.id === 1 ? undefined : row),
    })
  ).toEqual([]);
});

test("screen-words-bg-privacy: background indexing preserves fresh-install vectors and scrubs deleted rows", async () => {
  const fakeEmbedder = {
    embed: (texts: string[]) =>
      Promise.resolve(
        texts.map((t) =>
          /battery|lithium/i.test(t) ? [0.98, 0.1, 0, 0] : [0.1, 0.98, 0, 0]
        )
      ),
    model: "test-bg-v1",
  };
  let keptRow:
    | {
        app: string;
        appName: string;
        at: string;
        id: number;
        title: string;
        words: string;
      }
    | undefined;
  keepScreenWords(
    {
      app: "com.example.notes",
      appName: "Notes",
      lines: ["Fresh lithium battery notes"],
      title: "Fresh",
    },
    {
      dir: ARCHIVE,
      now: new Date("2026-12-23T08:00:00.000Z"),
      onKept: (row) => {
        keptRow = row;
      },
    }
  );
  expect(keptRow?.id).toBe(1);
  if (!keptRow) {
    throw new Error("expected keptRow");
  }
  await indexScreenWordRowsInBackground([keptRow], { embedder: fakeEmbedder });

  // First search on a fresh install must keep the background-embedded vector without wiping.
  let embedCalls = 0;
  const countingEmbedder = {
    embed: (texts: string[], as: "passage" | "query") => {
      if (as === "passage") {
        embedCalls += 1;
      }
      return fakeEmbedder.embed(texts);
    },
    model: "test-bg-v1",
  };
  expect(
    await searchScreenWordsSemantic("battery", {
      deletions: deletionsNow(),
      embedder: countingEmbedder,
      limit: 5,
      readRows: readScreenWordRows,
      transformRow: (row) => row,
    })
  ).toEqual([1]);
  expect(embedCalls).toBe(0);

  // Deleting row 1 before or after background indexing must scrub its vector too.
  await deleted({ refs: ["screen-words:1"] });
  expect(
    await searchScreenWordsSemantic("battery", {
      deletions: deletionsNow(),
      embedder: countingEmbedder,
      limit: 5,
      readRows: readScreenWordRows,
      transformRow: (row) => (row.id === 1 ? undefined : row),
    })
  ).toEqual([]);
  await indexScreenWordRowsInBackground([keptRow], { embedder: fakeEmbedder });
  const db = new Database(SCREEN_WORDS_SEARCH, { readonly: true });
  try {
    expect(
      db.query("select id from stint_vectors where id = 1").get()
    ).toBeNull();
  } finally {
    db.close();
  }
});

test("screen-words-semantic-years-and-burst: recalls rows older than 90 days and embeds bursts > 16 rows", async () => {
  // Row from 2 years ago (> 90 days).
  const twoYearsAgo = new Date("2024-06-15T10:00:00.000Z");
  keepScreenWords(
    {
      app: "com.example.browser",
      appName: "Arc",
      lines: ["Ancient lithium cathode chemistry review"],
      title: "Archive Paper",
    },
    { dir: ARCHIVE, now: twoYearsAgo }
  );

  // Burst of 24 recent rows (> previous 16-row cap), with target in the oldest row of the burst.
  const base = Date.parse("2026-12-20T09:00:00.000Z");
  for (let i = 0; i < 24; i += 1) {
    keepScreenWords(
      {
        app: "com.example.notes",
        appName: "Notes",
        lines: [
          i === 0
            ? "Burst target: lithium anode thermal runaway notes"
            : `Ordinary sourdough recipe note number ${i}`,
        ],
        title: `Note ${i}`,
      },
      { dir: ARCHIVE, now: new Date(base + i * 60_000) }
    );
  }

  const fakeEmbedder = {
    embed: (texts: string[]) =>
      Promise.resolve(
        texts.map((t) =>
          /battery|lithium|cathode|anode/i.test(t)
            ? [0.98, 0.1, 0, 0]
            : [0.1, 0.98, 0, 0]
        )
      ),
    model: "test-multiyear-v1",
  };

  const ids = await searchScreenWordsSemantic("battery", {
    deletions: NO_DELETIONS,
    embedder: fakeEmbedder,
    limit: 10,
    readRows: readScreenWordRows,
    transformRow: (row) => row,
  });
  // Both the 2-year-old row (id 1) and the 24th-from-newest burst row (id 2) must be found!
  expect(ids).toContain(1);
  expect(ids).toContain(2);
  expect(ids).toHaveLength(2);

  // Background incremental indexer stores lexical + vector entries for newly kept rows directly.
  await indexScreenWordRowsInBackground(
    [
      {
        app: "com.example.mail",
        appName: "Mail",
        at: "2026-12-21T10:00:00.000Z",
        id: 26,
        title: "Battery supplier",
        words: "Cathode shipment confirmed",
      },
    ],
    { embedder: fakeEmbedder }
  );
  const db = new Database(SCREEN_WORDS_SEARCH, { readonly: true });
  try {
    const vec = db
      .query<{ id: number }, [number]>(
        "select id from stint_vectors where id = ?"
      )
      .get(26);
    expect(vec?.id).toBe(26);
  } finally {
    db.close();
  }
});

test("screen-words-multiyear-lsh-and-merge: 3-year archive (>2000 rows) uses indexed app/at, LSH semantic recall, and incremental FTS5 merge", async () => {
  // Seed first row through keepScreenWords to initialize archive schema + screen_words_by_app_at index.
  keepScreenWords(
    {
      app: "com.example.browser",
      appName: "Arc",
      lines: ["Ancient 2024 Kyoto ryokan booking and 猫 cafe guide"],
      title: "Kyoto Trip",
    },
    { dir: ARCHIVE, now: new Date("2024-01-10T09:00:00.000Z") }
  );

  // Bulk-insert 2,399 additional rows spanning 3 years (total = 2,400 > 2,000 LSH & merge thresholds).
  const archivePath = archiveDb("screen");
  const archiveDbConn = new Database(archivePath);
  const allRows: {
    app: string;
    appName: string;
    at: string;
    id: number;
    title: string;
    words: string;
  }[] = [
    {
      app: "com.example.browser",
      appName: "Arc",
      at: "2024-01-10T09:00:00.000Z",
      id: 1,
      title: "Kyoto Trip",
      words: "Ancient 2024 Kyoto ryokan booking and 猫 cafe guide",
    },
  ];
  try {
    const appIdx = archiveDbConn
      .query<{ name: string }, []>(
        "select name from sqlite_master where type = 'index' and name = 'screen_words_by_app_at'"
      )
      .get();
    expect(appIdx?.name).toBe("screen_words_by_app_at");

    const startMs = Date.parse("2024-01-11T00:00:00.000Z");
    const stepMs = Math.floor((3 * 365 * 24 * 60 * 60 * 1000) / 2400);
    archiveDbConn
      .transaction(() => {
        const stmt = archiveDbConn.query(
          "insert into screen_words (at, app, appName, title, words) values (?, ?, ?, ?, ?)"
        );
        for (let i = 2; i <= 2400; i += 1) {
          const at = new Date(startMs + i * stepMs).toISOString();
          const title = i === 1200 ? "Deleted secret" : `Window ${i}`;
          const words =
            i === 1200
              ? "ephemeralsecrettoken999"
              : `Routine daily log entry number ${i} in workspace`;
          stmt.run(at, "com.example.notes", "Notes", title, words);
          allRows.push({
            app: "com.example.notes",
            appName: "Notes",
            at,
            id: i,
            title,
            words,
          });
        }
      })
      .immediate();
  } finally {
    archiveDbConn.close();
  }

  // Deterministic 32-dim embeddings: topic vector for Kyoto/ryokan, spread noise vectors for filler rows.
  const DIM = 32;
  const makeVec = (seed: number, isTarget: boolean): number[] => {
    const v = Array.from({ length: DIM }, () => 0);
    if (isTarget) {
      for (let d = 0; d < DIM; d += 1) {
        v[d] = d < 8 ? 0.35 : 0.01 * ((d % 3) - 1);
      }
      return v;
    }
    let s = (seed * 48_271) % 2_147_483_647 || 1;
    for (let d = 0; d < DIM; d += 1) {
      s = (s * 48_271) % 2_147_483_647;
      v[d] = d < 8 ? -0.25 : (s / 2_147_483_647 - 0.5) * 0.4;
    }
    return v;
  };

  let callSeed = 0;
  const scaleEmbedder = {
    embed: (texts: string[]) =>
      Promise.resolve(
        texts.map((t) => {
          callSeed += 1;
          return makeVec(callSeed, /kyoto|ryokan|japanese inn/i.test(t));
        })
      ),
    model: "test-lsh-32d",
  };

  // Index all 2,400 rows via background indexer in chunks so LSH bands (b0..b3) are populated.
  for (let i = 0; i < allRows.length; i += 600) {
    await indexScreenWordRowsInBackground(allRows.slice(i, i + 600), {
      embedder: scaleEmbedder,
    });
  }

  // 1-char CJK recall across 3 years hits cjk_grams index cleanly.
  const cjkIds = searchScreenWordsIndex("猫", {
    deletions: NO_DELETIONS,
    limit: 5,
    readRows: readScreenWordRows,
    transformRow: (row) => row,
  });
  expect(cjkIds).toEqual([1]);

  // Semantic recall over >2000 rows uses LSH buckets and finds the 3-year-old needle (id 1).
  const semIds = await searchScreenWordsSemantic("japanese inn", {
    deletions: NO_DELETIONS,
    embedder: scaleEmbedder,
    limit: 5,
    readRows: readScreenWordRows,
    transformRow: (row) => row,
  });
  expect(semIds).toEqual([1]);

  // Deleting a row on a >2000-doc index runs bounded negative-rank FTS5 merge, scrubbing the token on disk without rebuilding stint_vectors.
  const withDelete: Deletions = {
    cuts: new Map(),
    hidden: new Map(),
    oldHashes: new Set(),
    refs: new Set(["screen-words:1200"]),
  };
  expect(
    searchScreenWordsIndex("ephemeralsecrettoken999", {
      deletions: withDelete,
      limit: 5,
      readRows: readScreenWordRows,
      transformRow: (row) => (row.id === 1200 ? undefined : row),
    })
  ).toEqual([]);
  const db = new Database(SCREEN_WORDS_SEARCH);
  try {
    db.run("pragma wal_checkpoint(truncate)");
    expect(
      db
        .query<{ n: number }, []>("select count(*) as n from stint_vectors")
        .get()?.n
    ).toBe(2399);
    const plan = db
      .query<{ detail: string }, [string, number]>(
        "explain query plan select id, vec from stint_vectors where model = ? and b0 = ? order by at desc, id desc limit 100"
      )
      .all("test-lsh-32d", 0)
      .map((r) => r.detail)
      .join(" ");
    expect(plan).toContain("stint_vectors_b0");
  } finally {
    db.close();
  }
  const rawBytes = await Bun.file(SCREEN_WORDS_SEARCH).bytes();
  expect(Buffer.from(rawBytes).includes("ephemeralsecrettoken999")).toBe(false);
});

test("screen-words-redaction: secrets in title and words are redacted before indexing and all read surfaces, while cuts and non-secret IDs keep working", async () => {
  const recent = new Date();
  const fakeSk = ["sk-proj-", "1234567890abcdefghij"].join("");
  const fakeGh = ["ghp_", "1234567890abcdefghij"].join("");
  const pemStart = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
  const pemEnd = ["-----END", "PRIVATE KEY-----"].join(" ");
  keepScreenWords(
    {
      app: "com.example.vault",
      appName: "Vault",
      lines: [
        pemStart,
        "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw",
        pemEnd,
        "IBAN FR76 3000 4000 0312 3456 7890 143",
        "Card 4970 1234 5678 9012",
        "Password:",
        "UltraSecretPass99",
        `Key ${fakeSk}`,
        "Photo 3EB0C4F5A1B2C3D4E5F6A7B8C9D0E1F2A3B4.jpeg",
        "Keep visible marbeck invoice note",
      ],
      title: `Secrets ${fakeGh}`,
    },
    { dir: ARCHIVE, now: recent }
  );

  // None of the secrets are searchable via FTS5 or returned by screenWordsFound / openScreenWords / phone search / semantic search.
  for (const leak of [
    "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw",
    "FR76",
    "4970",
    "UltraSecretPass99",
    fakeSk,
    fakeGh,
  ]) {
    expect(screenWordsFound(leak, {})).toBe("");
    expect(await searchScreenWordsForPhone(leak)).toEqual([]);
  }

  const opened = openScreenWords("screen-words:1") ?? "";
  expect(opened).not.toContain("MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw");
  expect(opened).not.toContain("FR76");
  expect(opened).not.toContain("4970 1234");
  expect(opened).not.toContain("UltraSecretPass99");
  expect(opened).not.toContain(fakeSk);
  expect(opened).not.toContain(fakeGh);
  expect(opened).toContain("3EB0C4F5A1B2C3D4E5F6A7B8C9D0E1F2A3B4.jpeg");
  expect(opened).toContain("Keep visible marbeck invoice note");

  // Normal text and long non-secret IDs still search and return unchanged.
  expect(screenWordsFound("marbeck invoice", {})).toContain(
    "Keep visible marbeck invoice note"
  );
  expect(
    screenWordsFound("3EB0C4F5A1B2C3D4E5F6A7B8C9D0E1F2A3B4", {})
  ).toContain("3EB0C4F5A1B2C3D4E5F6A7B8C9D0E1F2A3B4.jpeg");

  // Semantic embedding receives redacted text only, never raw secrets.
  const embeddedTexts: string[] = [];
  const fakeEmbedder = {
    embed: (texts: string[]) => {
      embeddedTexts.push(...texts);
      return Promise.resolve(texts.map(() => [1, 0, 0, 0]));
    },
    model: "test-redact-v1",
  };
  const semanticOut = await screenWordsFoundWithMeaning(
    "marbeck",
    {},
    fakeEmbedder
  );
  expect(semanticOut).toContain("Keep visible marbeck invoice note");
  expect(semanticOut).not.toContain("UltraSecretPass99");
  const phoneSemantic = await searchScreenWordsForPhone("marbeck", {
    embedder: fakeEmbedder,
    semantic: true,
  });
  expect(phoneSemantic).toHaveLength(1);
  expect(phoneSemantic[0]?.title).not.toContain(fakeGh);
  for (const t of embeddedTexts) {
    expect(t).not.toContain("UltraSecretPass99");
    expect(t).not.toContain(fakeSk);
    expect(t).not.toContain(fakeGh);
  }

  // A Cut placed after the redacted secrets matches and blanks cleanly via deleteFromMemory / readScreenWordsToDelete.
  await deleted({
    cuts: [{ quote: "marbeck invoice note", ref: "screen-words:1" }],
  });
  expect(screenWordsFound("marbeck invoice", {})).toBe("");
  expect(openScreenWords("screen-words:1")).not.toContain(
    "marbeck invoice note"
  );
  expect(openScreenWords("screen-words:1")).toContain(
    "3EB0C4F5A1B2C3D4E5F6A7B8C9D0E1F2A3B4.jpeg"
  );
});

test("screen-words-index-version: pre-existing v5 index with unredacted FTS terms rebuilds cleanly to v6", () => {
  keep(8, ["Password:", "OldLeakedSecret42", "Harbour ferry timetable"]);
  // Seed a v5 index containing the unredacted secret.
  const legacy = new Database(SCREEN_WORDS_SEARCH);
  try {
    legacy.run("pragma user_version = 5");
    legacy.run(
      "create table docs (id integer primary key, at text not null, app text not null)"
    );
    legacy.run(
      "create virtual table hits using fts5(title, words, appName, tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3')"
    );
    legacy.run(
      "insert into docs (id, at, app) values (1, '2026-11-10T08:00:00.000Z', 'com.example.reader')"
    );
    legacy.run(
      "insert into hits (rowid, title, words, appName) values (1, 'reader window', 'OldLeakedSecret42', 'Reader')"
    );
  } finally {
    legacy.close();
  }

  expect(screenWordsFound("OldLeakedSecret42", {})).toBe("");
  expect(screenWordsFound("harbour ferry", {})).toContain(
    "Harbour ferry timetable"
  );
  const upgraded = new Database(SCREEN_WORDS_SEARCH, { readonly: true });
  try {
    const version = upgraded
      .query<{ user_version: number }, []>("pragma user_version")
      .get()?.user_version;
    expect(version).toBe(6);
  } finally {
    upgraded.close();
  }
});

test("screen-words-background-redaction: incremental capture indexer redacts secrets before FTS5 and embeddings", async () => {
  const fakeSk = ["sk-proj-", "9876543210abcdefghij"].join("");
  const fakeGh = ["ghp_", "9876543210abcdefghij"].join("");
  const embedded: string[] = [];
  const fakeEmbedder = {
    embed: (texts: readonly string[]) => {
      embedded.push(...texts);
      return Promise.resolve(texts.map(() => [1, 0, 0, 0]));
    },
    model: "test-redaction-bg",
  };

  await indexScreenWordRowsInBackground(
    [
      {
        app: "com.example.term",
        appName: "Terminal",
        at: at(9).toISOString(),
        id: 1,
        title: `Deploy ${fakeGh}`,
        words: `API key ${fakeSk}\nPassword:\nLiveCaptureSecret77\nHarbour deploy ready`,
      },
    ],
    { embedder: fakeEmbedder }
  );

  expect(embedded.length).toBe(1);
  expect(embedded[0]).not.toContain(fakeSk);
  expect(embedded[0]).not.toContain(fakeGh);
  expect(embedded[0]).not.toContain("LiveCaptureSecret77");
  expect(embedded[0]).toContain("Harbour deploy ready");

  const rawBytes = await Bun.file(SCREEN_WORDS_SEARCH).bytes();
  const rawBuf = Buffer.from(rawBytes);
  expect(rawBuf.includes(fakeSk)).toBe(false);
  expect(rawBuf.includes(fakeGh)).toBe(false);
  expect(rawBuf.includes("LiveCaptureSecret77")).toBe(false);
});

test("screen-words-span-offset-deletion: incremental deletion removes UTC-stored rows matched by an offset-formatted span", async () => {
  // 09:00Z = 16:00+07:00 (inside 15:30+07:00..16:30+07:00); 11:00Z = 18:00+07:00 (outside).
  keep(9, ["OffsetSpanDeletedToken"]);
  keep(11, ["OffsetSpanKeptToken"]);
  // Warm the FTS5 index before applying the deletion delta.
  expect(screenWordsFound("OffsetSpanDeletedToken", {})).toContain(
    "OffsetSpanDeletedToken"
  );
  expect(screenWordsFound("OffsetSpanKeptToken", {})).toContain(
    "OffsetSpanKeptToken"
  );

  // parseScreenWordsRef normalizes the +07:00 span to UTC (08:30Z..09:30Z) so docs_by_at range seek matches the 09:00Z row.
  await deleted({
    refs: ["screen-words:2026-11-10T15:30:00+07:00/2026-11-10T16:30:00+07:00"],
  });
  expect(screenWordsFound("OffsetSpanDeletedToken", {})).toBe("");
  expect(screenWordsFound("OffsetSpanKeptToken", {})).toContain(
    "OffsetSpanKeptToken"
  );
  const rawBuf = Buffer.from(await Bun.file(SCREEN_WORDS_SEARCH).bytes());
  expect(rawBuf.includes("OffsetSpanDeletedToken")).toBe(false);
  expect(rawBuf.includes("OffsetSpanKeptToken")).toBe(true);
});
