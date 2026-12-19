import { Database } from "bun:sqlite";
import { describe, expect, it, spyOn, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { writeJson } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { promptNameOf } from "../../models/prompt-parts";
import { Correction } from "../../records/correction";
import type { ModelAnalysisResult } from "../../records/model-analysis-result";
import { SUMMARY_READ } from "../../records/model-analysis-result";
import type { Observation } from "../../records/observation";
import type { Unit } from "../../records/unit";
import { readSpokenTurns } from "../../sources/voice-server/voice-server-conversations";
import { apply } from "../../sources/voice-server/voice-server-feed";
import { openStore, storeFiles } from "../../sources/voice-server/voice-store";
import { buildIndex } from "../../test-data/build-index";
import { countReads } from "../../test-data/read-counter";
import { madeBy } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
} from "../../test-data/store-fixtures";
import { readCorrections } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { cutOf, NO_DELETIONS } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import {
  readEpisodesByIds,
  readEpisodesOverlapping,
} from "../index/memory-reads";
import { currentSummaries } from "../people/conversation-summaries";
import { READS } from "../people/read-replies";
import { storeReply } from "../people/store-reply";
import { heldLines } from "../reads/read-person-page";
import { parseRef } from "../refs/refs";
import {
  CORRECTIONS,
  EPISODES,
  INDEX,
  readReplyPath,
  situationPath,
  UNITS,
} from "../store/memory-paths";
import { turnKey } from "../units/voice-units";
import { reindex, syncSearchedEpisodes } from "./index-writer";
import {
  EPISODE_SYNC_BUSY_MS,
  readSituations,
  search,
  shownVoiceHitsOf,
} from "./search";

const NO_EXTRA = () => [] as const;
const searchPlain = (
  words: string,
  range: { busyMs?: number; from?: string; to?: string } = {}
) => search(words, range, NO_EXTRA);

test("search: an observation hit names the unit it comes from and who is in it", async () => {
  const path = INDEX;
  mkdirSync(dirname(path), { recursive: true });
  const o = {
    at: "2026-10-14T10:01:00.000Z",
    date: "2026-10-14",
    id: "obs_1",
    importance: 2,
    quote: "il est à rework",
    source: { channel: "voice", ref: "j:0@x" },
    subjects: ["project:photo-app"],
    text: "Jean will rework the photo-app beautify prompt.",
    type: "to_do",
    unit: "unit_000000000001",
  } as unknown as Observation;
  const unit: Unit = {
    date: "2026-10-14",
    end: "2026-10-14T10:30:00.000Z",
    hash: "0000000000000001",
    id: "unit_000000000001",
    key: "voice:1",
    people: ["person:jerome", "unknown:Bob"],
    refs: ["j:0@x"],
    schemaVersion: 1,
    source: "voice",
    start: "2026-10-14T10:00:00.000Z",
    stats: { chars: 0, fromMe: 0, items: 1 },
    title: "Improving output prompts before advertising tests",
  };
  const statusInputs = {
    corrections: [],
    live: new Set([unit.id]),
    retired: new Map(),
    standing: new Map(),
  };
  buildIndex([o], path, statusInputs, [{ unit }]);
  const db = new Database(path, { readonly: true });
  try {
    const hitOf = async (words: string, range = {}) =>
      (await searchPlain(words, range))
        .split("\n")
        .find((line) => line.startsWith("- obs_1 "));
    const hit = await hitOf("beautify");
    expect(hit).toEndWith(
      '(voice "Improving output prompts before advertising tests"; jerome, Bob)'
    );
    // A handle held across a rebuild reads the new index (one held across a file swap failed).
    buildIndex(
      [{ ...o, text: "Jean will polish the prompt." }],
      path,
      statusInputs
    );
    expect(await hitOf("beautify")).toBeUndefined();
    expect(await hitOf("polish")).toContain("polish the prompt");
    expect(db.query("select text from observations").get()).toEqual({
      text: "Jean will polish the prompt.",
    });
    // A table no schema has any more goes at the next rebuild.
    const writer = new Database(path);
    writer.run("create table stale (x)");
    writer.close();
    buildIndex([o], path, statusInputs, [{ unit }]);
    expect(
      db.query("select name from sqlite_schema where name = 'stale'").get()
    ).toBeNull();
    // A rebuild that fails leaves the last index whole.
    expect(() =>
      buildIndex(
        [{ ...o, source: undefined } as unknown as Observation],
        path,
        statusInputs
      )
    ).toThrow();
    expect(await hitOf("beautify")).toBe(hit);
    // A unit's people are kept once each: the index takes them as reindex maps them today (two refs may fold into one).
    buildIndex([o], path, statusInputs, [
      { unit: { ...unit, people: ["person:jerome", "person:jerome"] } },
    ]);
    expect(
      db.query("select person from unit_people where unit = ?").all(unit.id)
    ).toEqual([{ person: "person:jerome" }]);
    buildIndex([o], path, statusInputs, [{ unit }]);
    // `from`/`to` bound observations and units too, both days included.
    expect(await hitOf("beautify", { from: "2026-10-14" })).toBe(hit);
    expect(await hitOf("beautify", { to: "2026-10-14" })).toBe(hit);
    expect(await hitOf("beautify", { from: "2026-10-15" })).toBeUndefined();
    expect(await hitOf("beautify", { to: "2026-10-13" })).toBeUndefined();
    // What Life holds about someone: by source and by month, and what it can't hold.
    const cover = heldLines(db, "person:jerome", []);
    expect(cover).toContain(
      "- voice: 1 units, 2026-10-14 to 2026-10-14 (Life holds it since 2026-10-14)"
    );
    // The pendant's other days of the month, from its first day on: the voice server was never asked, so nobody can tell.
    expect(cover).toContain(
      "- 2026-10: 1 units (voice 1), 0 observations, 0 episodes; unknown: voice 17 days"
    );
    expect(cover.at(-1)).toContain("calls");
    // A unit rewritten in place updates incrementally via `reindex` while keeping observations intact.
    mkdirSync(UNITS, { recursive: true });
    writeFileSync(
      join(UNITS, `${unit.date}.jsonl`),
      `${JSON.stringify({ ...unit, title: "Plumbing call" })}\n`
    );
    try {
      await reindex(path);
      // Re-index observations only via buildIndex fixture check: incremental reindex replaces the unit row cleanly.
      expect(
        db.query<{ title: string }, []>("select title from units").get()?.title
      ).toBe("Plumbing call");
      expect(db.query("select count(*) as n from units").get()).toEqual({
        n: 1,
      });
    } finally {
      rmSync(UNITS, { force: true, recursive: true });
    }
  } finally {
    db.close();
    rmSync(path, { force: true });
  }
});

test("search survives an absent or broken voice store without creating or modifying it", async () => {
  const { file } = storeFiles();
  mkdirSync(dirname(INDEX), { recursive: true });
  buildIndex([], INDEX, {
    corrections: [],
    live: new Set(),
    retired: new Map(),
    standing: new Map(),
  });
  const listening = spyOn(
    await import("../units/sources"),
    "listening"
  ).mockReturnValue(true);
  const embed = spyOn(
    await import("./vectors"),
    "embedQuery"
  ).mockResolvedValue({});
  const voice = spyOn(
    await import("../../sources/voice-server/voice-server-search"),
    "searchVoice"
  ).mockResolvedValue([
    {
      capturedFrom: null,
      conversationId: "conversation-test",
      firstTurn: 0,
      jobId: "job-test",
      lastTurn: 0,
      speakers: [],
      text: "test words",
    },
  ]);
  try {
    expect(await searchPlain("test words")).toContain(
      "(voice search unavailable:"
    );
    expect(existsSync(file)).toBe(false);
    mkdirSync(dirname(file), { recursive: true });
    const broken = new Database(file);
    try {
      broken.run("create table unrelated (id text)");
      expect(await searchPlain("test words")).toContain(
        "(voice search unavailable:"
      );
      expect(broken.query("select name from sqlite_schema").all()).toEqual([
        { name: "unrelated" },
      ]);
    } finally {
      broken.close();
    }
  } finally {
    voice.mockRestore();
    embed.mockRestore();
    listening.mockRestore();
    rmSync(file, { force: true });
    rmSync(INDEX, { force: true });
  }
});

test("a voice hit is shown under a ref that opens its moment, never a turn's number to join to its conversation's id", async () => {
  mkdirSync(dirname(INDEX), { recursive: true });
  buildIndex([], INDEX, {
    corrections: [],
    live: new Set(),
    retired: new Map(),
    standing: new Map(),
  });
  const store = openStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [
        turnFixture(0, "2026-10-14T10:00:00.000Z", null, null),
        turnFixture(1, "2026-10-14T10:01:00.000Z", null, null),
      ],
    })
  );
  store.db.close();
  const listening = spyOn(
    await import("../units/sources"),
    "listening"
  ).mockReturnValue(true);
  const embed = spyOn(
    await import("./vectors"),
    "embedQuery"
  ).mockResolvedValue({});
  const voice = spyOn(
    await import("../../sources/voice-server/voice-server-search"),
    "searchVoice"
  ).mockResolvedValue([
    {
      capturedFrom: "2026-10-14T10:01:00.000Z",
      conversationId: "c1",
      firstTurn: 1,
      jobId: "job-1",
      lastTurn: 1,
      speakers: [],
      text: "the blue sofa",
    },
  ]);
  try {
    const line = (await searchPlain("blue sofa"))
      .split("\n")
      .find((l) => l.includes("the blue sofa"));
    const ref = line?.split(" ")[1] ?? "";
    expect(ref).toBe("job-1:1@2026-10-14T10:01:00.000Z");
    expect(parseRef(ref)).toMatchObject({ kind: "turn", turnIndex: 1 });
    expect(line).toContain(" in c1: ");
    expect(line).not.toMatch(/\bturn \d/u);
  } finally {
    voice.mockRestore();
    embed.mockRestore();
    listening.mockRestore();
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(`${storeFiles().file}${suffix}`, { force: true });
    }
    rmSync(INDEX, { force: true });
  }
});

test("a summaries read that fails says so in the answer, never an answer silently short of them", async () => {
  mkdirSync(dirname(INDEX), { recursive: true });
  buildIndex([], INDEX, {
    corrections: [],
    live: new Set(),
    retired: new Map(),
    standing: new Map(),
  });
  const failing = spyOn(
    await import("../people/conversation-summaries"),
    "currentSummaries"
  ).mockRejectedValue(new Error("store locked"));
  try {
    expect(await searchPlain("test words")).toContain(
      "(conversation summaries unavailable: store locked)"
    );
  } finally {
    failing.mockRestore();
    rmSync(INDEX, { force: true });
  }
});

test("a search opens with his situation when it names no one, then others' lines on the episodes it shows", async () => {
  const [ep, other] = ["ep_00000000000a", "ep_00000000000b"];
  const ANA = "person:test-ana";
  const write = (
    subject: string,
    parts: { cites: string[]; markdown: string }[]
  ) =>
    writeJson(situationPath(subject), {
      built: "2026-11-05T00:00:00.000Z",
      inputs: "0123456789abcdef",
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: promptNameOf("memory-situation.v5"),
        run: "r",
      },
      parts,
      schemaVersion: 2,
      shown: [],
      subject,
    });
  write(OWNER, [
    { cites: [ep], markdown: "He argues with his father about the house." },
  ]);
  write(ANA, [
    { cites: [ep], markdown: "Ana helps with the house." },
    { cites: [other], markdown: "Ana moved flats." },
  ]);
  const live = [ep, other].map((id) => ({ id, people: [{ ref: ANA }] }));
  const header = `(Life's reading, written to Test as "you"):`;
  try {
    await expect(
      readSituations(
        "what bothers me lately",
        live,
        new Set([ep]),
        true,
        NO_EXTRA
      )
    ).resolves.toEqual([
      `Test's situation ${header}`,
      `He argues with his father about the house. [${ep}]`,
      "",
      `Situation with Test Ana, on the episodes below ${header}`,
      `Ana helps with the house. [${ep}]`,
      "",
    ]);
    // A search into given days is not about now: his own shows only where it cites what was found, like anyone's.
    await expect(
      readSituations(
        "what bothers me lately",
        live,
        new Set([other]),
        false,
        NO_EXTRA
      )
    ).resolves.toEqual([
      `Situation with Test Ana, on the episodes below ${header}`,
      `Ana moved flats. [${other}]`,
      "",
    ]);
    // A person named shows whole; his own then shows only where it cites what was found.
    await expect(
      readSituations("how is test ana", live, new Set([ep]), true, NO_EXTRA)
    ).resolves.toEqual([
      `Situation with Test Ana ${header}`,
      `Ana helps with the house. [${ep}]`,
      `Ana moved flats. [${other}]`,
      "",
      `Test's situation, on the episodes below ${header}`,
      `He argues with his father about the house. [${ep}]`,
      "",
    ]);
    // One episode read for every situation, asking only what the parts shown cite.
    const asked: string[][] = [];
    await readSituations(
      "what bothers me lately",
      (cited) => {
        asked.push(cited);
        return live.filter((m) => cited.includes(m.id));
      },
      new Set([ep]),
      true,
      NO_EXTRA
    );
    expect(asked).toEqual([[ep]]);
  } finally {
    rmSync(situationPath(OWNER), { force: true });
    rmSync(situationPath(ANA), { force: true });
  }
});

test("search: a conversation summary is found by a word of it and listed with the ref that opens it", async () => {
  const at = "2026-10-14T10:00:00.000Z";
  const store = openStore();
  store.db.run("update feed_state set refolding = 0 where id = 1");
  apply(
    store,
    pageFixture({
      conversations: [conversation("c-search")],
      turns: [
        {
          ...turnFixture(0, at, null, null, "c-search", true),
          jobId: "job-search",
        },
        {
          ...turnFixture(1, at, "p1", "Dana", "c-search"),
          jobId: "job-search",
        },
      ],
    })
  );
  const keys = readSpokenTurns(store, new Map())
    .filter((t) => t.jobId === "job-search")
    .map(turnKey);
  store.db.close();
  const line = {
    at,
    madeBy: { ...madeBy, prompt: READS.conversation_summary.prompt },
    messages: keys,
    promptDigest: "0123456789abcdef",
    read: SUMMARY_READ,
    reply: {
      subjects: [{ label: "Gutter repair", line: 1 }],
      summary: "They priced the gutter repair.",
    },
    schemaVersion: 1,
    starts: [0],
  } as ModelAnalysisResult;
  storeReply(line, at);
  try {
    mkdirSync(dirname(INDEX), { recursive: true });
    const [held] = await currentSummaries();
    expect(held?.ref).toBe(`job-search:0@${at}`);
    buildIndex(
      [],
      INDEX,
      {
        corrections: [],
        live: new Set(),
        retired: new Map(),
        standing: new Map(),
      },
      [],
      new Date("2099-01-01"),
      [],
      held ? [held] : []
    );
    const found = await searchPlain("gutter");
    expect(found).toContain("Conversation summaries (");
    expect(found).toContain(
      "Gutter repair: They priced the gutter repair. (`fetch person:me/conversation/job-search:0@" +
        at +
        "`)"
    );
    // Stored summaries remain searchable without a voice store; this read never creates it.
    const { file } = storeFiles();
    renameSync(file, `${file}.held`);
    try {
      expect(await searchPlain("gutter")).toContain("Conversation summaries (");
      expect(existsSync(file)).toBe(false);
    } finally {
      renameSync(`${file}.held`, file);
    }
  } finally {
    rmSync(readReplyPath(at), { force: true });
    rmSync(INDEX, { force: true });
    const cleanup = openStore();
    cleanup.db.run("delete from turns where job_id = 'job-search'");
    cleanup.db.close();
  }
});

test("a voice passage shows only while every turn of its span is his: a turn deleted, or cut words in, drops it whole", () => {
  const hits = [
    { firstTurn: 0, jobId: "job-1", lastTurn: 1, text: "one" },
    { firstTurn: 2, jobId: "job-1", lastTurn: 3, text: "two" },
    { firstTurn: 4, jobId: "job-2", lastTurn: 4, text: "three" },
  ];
  const shown = (d: Deletions) => shownVoiceHitsOf(hits, d).map((h) => h.text);
  expect(shown(NO_DELETIONS)).toEqual(["one", "two", "three"]);
  // The span's middle turn goes: the voice server's passage would show half of what was said, so the whole hit goes.
  expect(shown({ ...NO_DELETIONS, refs: new Set(["job-1:2"]) })).toEqual([
    "one",
    "three",
  ]);
  // A cut inside one of its turns: the passage's words are the voice server's as they were, at places of its own.
  expect(
    shown({
      ...NO_DELETIONS,
      cuts: new Map([["job-1:1", [cutOf("job-1:1", "one", 0, 3)]]]),
    })
  ).toEqual(["two", "three"]);
});

test("search hides deleted observations, units, and source-qualified messages live before any index rebuild", async () => {
  mkdirSync(dirname(INDEX), { recursive: true });
  const waUnit = {
    date: "2026-10-14",
    end: "2026-10-14T10:05:00.000Z",
    hash: "a".repeat(16),
    id: "unit_00000000wa01",
    key: "chat-wa",
    people: ["owner"],
    refs: ["m1", "m3"],
    schemaVersion: 1 as const,
    source: "whatsapp" as const,
    start: "2026-10-14T10:00:00.000Z",
    stats: { chars: 40, fromMe: 1, items: 3 },
    title: "Lantern chat",
  };
  const imUnit = {
    ...waUnit,
    hash: "b".repeat(16),
    id: "unit_00000000im01",
    key: "chat-im",
    source: "imessage" as const,
    title: "Harbor chat",
  };
  const waObs: Observation = {
    area: "home",
    at: "2026-10-14T10:02:00.000Z",
    confidence: 0.95,
    date: "2026-10-14",
    id: "obs_00000000aaaa",
    importance: 3,
    madeBy: {
      engine: "claude",
      model: "test",
      prompt: "p",
      run: "r",
      unitHash: "a".repeat(16),
    },
    quote: "secret lantern code",
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: "m2" },
    speaker: "person:me",
    subjects: ["person:me"],
    text: "WhatsApp lantern note",
    type: "news",
    tz: "UTC",
    unit: waUnit.id,
    validFrom: "2026-10-14",
    validTo: null,
    when: null,
  };
  const imObs: Observation = {
    ...waObs,
    id: "obs_00000000bbbb",
    madeBy: { ...waObs.madeBy, unitHash: "b".repeat(16) },
    quote: "harbor lantern note",
    source: { channel: "imessage", ref: "m2" },
    text: "iMessage lantern note",
    unit: imUnit.id,
  };
  buildIndex(
    [waObs, imObs],
    INDEX,
    {
      corrections: [],
      live: new Set([waUnit.id, imUnit.id]),
      retired: new Map(),
      standing: new Map(),
    },
    [{ unit: waUnit }, { unit: imUnit }]
  );
  const embed = spyOn(
    await import("./vectors"),
    "embedQuery"
  ).mockResolvedValue({});
  try {
    const before = await searchPlain("lantern");
    expect(before).toContain("WhatsApp lantern note");
    expect(before).toContain("iMessage lantern note");
    expect(before).toContain("Lantern chat");

    // Delete msg:whatsapp|m2 WITHOUT rebuilding index.sqlite: WhatsApp observation hides immediately,
    // while iMessage observation with the same raw id "m2" stays visible.
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-10-14T11:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: ["a".repeat(16)],
        refs: ["msg:whatsapp|m2"],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const afterMsg = await searchPlain("lantern");
    expect(afterMsg).not.toContain("WhatsApp lantern note");
    expect(afterMsg).toContain("iMessage lantern note");

    // Deleting waUnit whole hides its unit row immediately without reindexing.
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-10-14T11:01:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: [waUnit.id],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    expect(await searchPlain("lantern")).not.toContain("Lantern chat");
  } finally {
    embed.mockRestore();
    rmSync(CORRECTIONS, { force: true });
    rmSync(INDEX, { force: true });
  }
});

const episodeLineFixture = (id: string, title: string, what: string): string =>
  `${JSON.stringify({
    copies: [],
    day: "2031-03-02",
    end: null,
    id,
    importance: 2,
    madeBy,
    people: [],
    place: null,
    schemaVersion: 1,
    start: "2031-03-02 10:00",
    title,
    units: [`unit_${id.slice(3)}`],
    what,
    within: null,
  })}\n`;

test("search-unranged-sees-corrected-episode-text: an unranged search catches the episode text and his corrections up, decodes only those episodes, and waits at most 2 s for a held index", async () => {
  const day = join(EPISODES, "2031-03-02.jsonl");
  const others = join(EPISODES, "2031-03-01.jsonl");
  mkdirSync(EPISODES, { recursive: true });
  writeFileSync(
    others,
    Array.from({ length: 20 }, (_, i) =>
      episodeLineFixture(
        `ep_00000000a${String(i).padStart(3, "0")}`,
        "Errand",
        "Shopping."
      )
    ).join("")
  );
  writeFileSync(
    day,
    episodeLineFixture(
      "ep_0000000000c1",
      "Harbour picnic",
      "Lunch by the harbour."
    ) +
      episodeLineFixture(
        "ep_0000000000c2",
        "Lantern market",
        "Walked the lantern market."
      )
  );
  try {
    await reindex();
    appendFileSync(
      day,
      episodeLineFixture(
        "ep_0000000000c1",
        "Lighthouse picnic",
        "Lunch at the lighthouse."
      )
    );
    appendFileSync(
      CORRECTIONS,
      `${JSON.stringify({
        at: "2031-03-03T10:00:00.000Z",
        kind: "wrong",
        observations: ["ep_0000000000c2"],
        schemaVersion: 1,
      })}\n`
    );
    const count = await countReads(() =>
      syncSearchedEpisodes(readCorrections())
    );
    expect(
      count.statements
        .filter((s) => s.sql.startsWith("select day, id, raw_json"))
        .map((s) => s.rows)
    ).toEqual([3]);
    expect(await searchPlain("lighthouse")).toContain("ep_0000000000c1");
    expect(await searchPlain("harbour")).not.toContain("ep_0000000000c1");
    expect(await searchPlain("lantern")).not.toContain("ep_0000000000c2");

    // Held index: another connection's write transaction; search returns the last indexed text, no error.
    expect(EPISODE_SYNC_BUSY_MS).toBe(2000);
    appendFileSync(
      day,
      episodeLineFixture(
        "ep_0000000000c1",
        "Ferry picnic",
        "Lunch on the ferry."
      )
    );
    const holder = new Database(INDEX);
    holder.run("begin immediate");
    try {
      expect(
        await searchPlain("lighthouse", { busyMs: SHORT_BUSY_MS })
      ).toContain("ep_0000000000c1");
    } finally {
      holder.run("rollback");
      holder.close();
    }
  } finally {
    rmSync(day, { force: true });
    rmSync(others, { force: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(INDEX, { force: true });
  }
});

const BUSY_DAY_RANGE = { from: "2031-03-01", to: "2031-03-03" };
const BUSY_EPISODE_ID = "ep_0000000000b1";
const NO_WAIT_BUSY_MS = 0;
const SHORT_BUSY_MS = 50;

const seedBusyEpisodeIndex = async (): Promise<string> => {
  const day = join(EPISODES, "2031-03-02.jsonl");
  await mkdir(EPISODES, { recursive: true });
  await writeFile(
    day,
    episodeLineFixture(
      BUSY_EPISODE_ID,
      "Harbour ferry",
      "Crossed the harbour by ferry."
    )
  );
  await reindex();
  await appendFile(
    day,
    episodeLineFixture(
      BUSY_EPISODE_ID,
      "Harbour ferry updated",
      "Crossed the harbour later."
    )
  );
  return day;
};

const readBusyByIds = (busyMs: number): string[] =>
  readEpisodesByIds([BUSY_EPISODE_ID], readCorrections(), INDEX, busyMs).map(
    (item) => item.id
  );

const readBusyOverlapping = (busyMs: number): string[] =>
  readEpisodesOverlapping(BUSY_DAY_RANGE, readCorrections(), INDEX, busyMs).map(
    (item) => item.id
  );

const withSeededBusyIndex = async (run: () => Promise<void>): Promise<void> => {
  const day = await seedBusyEpisodeIndex();
  try {
    await run();
  } finally {
    await rm(day, { force: true });
    await rm(INDEX, { force: true });
  }
};

describe("search-busy-index-reads-readonly", () => {
  it("ranged search returns last synced episodes when index.sqlite holds a write transaction", async () => {
    await withSeededBusyIndex(async () => {
      const holder = new Database(INDEX);
      holder.run("begin immediate");
      try {
        expect(
          await searchPlain("harbour", {
            ...BUSY_DAY_RANGE,
            busyMs: SHORT_BUSY_MS,
          })
        ).toContain(BUSY_EPISODE_ID);
        expect(readBusyOverlapping(SHORT_BUSY_MS)).toStrictEqual([
          BUSY_EPISODE_ID,
        ]);
      } finally {
        holder.run("rollback");
        holder.close();
      }
    });
  });

  it("busyMs=0 reads read-only directly without calling openWritable", async () => {
    await withSeededBusyIndex(async () => {
      const openWritableSpy = spyOn(
        await import("../../core/sqlite"),
        "openWritable"
      );
      try {
        expect(readBusyByIds(NO_WAIT_BUSY_MS)).toStrictEqual([BUSY_EPISODE_ID]);
        expect(openWritableSpy).not.toHaveBeenCalled();
      } finally {
        openWritableSpy.mockRestore();
      }
    });
  });

  it("falls back to read-only when openWritable throws busy and rethrows non-busy errors", async () => {
    await withSeededBusyIndex(async () => {
      const openWritableSpy = spyOn(
        await import("../../core/sqlite"),
        "openWritable"
      ).mockImplementation(() => {
        throw new Error("database is locked");
      });
      try {
        expect(readBusyByIds(SHORT_BUSY_MS)).toStrictEqual([BUSY_EPISODE_ID]);
        expect(readBusyOverlapping(SHORT_BUSY_MS)).toStrictEqual([
          BUSY_EPISODE_ID,
        ]);
        expect(() =>
          syncSearchedEpisodes(readCorrections(), INDEX, SHORT_BUSY_MS)
        ).not.toThrow();
        openWritableSpy.mockImplementation(() => {
          throw new Error("disk I/O error");
        });
        expect(() => readBusyOverlapping(SHORT_BUSY_MS)).toThrow(
          "disk I/O error"
        );
      } finally {
        openWritableSpy.mockRestore();
      }
    });
  });
});
