import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { setSettings, settings } from "../../core/settings";
import { cursorAt } from "../../memory/asks/draft";
import { readCorrections } from "../../memory/corrections/corrections";
import { deletionsOf, isDeleted } from "../../memory/corrections/deletions";
import { observationStatusOf } from "../../memory/corrections/status-folds";
import { loadTruth } from "../../memory/identity/read-truth";
import { readRawUnitsByIds } from "../../memory/index/memory-reads";
import { readRecentVoice } from "../../memory/intake/arrival-intake";
import { readChatHistory } from "../../memory/lookups/chat-events";
import { readFetch } from "../../memory/lookups/words";
import { readObservationStatusInputs } from "../../memory/observations/observation-status";
import { wroteSince } from "../../memory/owner-requests/draft-send";
import { currentSummaries } from "../../memory/people/conversation-summaries";
import { READS } from "../../memory/people/read-replies";
import { storeReply } from "../../memory/people/store-reply";
import { chatHits } from "../../memory/search/chat-hits";
import { reindex } from "../../memory/search/index-writer";
import {
  CORRECTIONS,
  INDEX,
  OBSERVATIONS,
  SITUATIONS,
  UNITS,
} from "../../memory/store/memory-paths";
import { readIndex } from "../../memory/store/read-index";
import { dayRange } from "../../memory/time/zone-store";
import { gather } from "../../memory/units/gather";
import { readRawUnitDays, readUnitDays } from "../../memory/units/read-units";
import { deletedReadOf, tablesOf } from "../../memory/units/sources";
import { voiceUnitId } from "../../memory/units/unit-ids";
import { transcripts } from "../../memory/units/unit-words";
import { syncVoiceUnits, writeUnits } from "../../memory/units/unit-writer";
import { turnKey } from "../../memory/units/voice-units";
import {
  HISTORIES,
  historyShownKeyOf,
  readHistory,
} from "../../personal/histories";
import {
  PERSONAS,
  personaShownKeyOf,
  readPersona,
} from "../../personal/personas";
import type { Correction } from "../../records/correction";
import { Correction as CorrectionSchema } from "../../records/correction";
import { Observation } from "../../records/observation";
import type { SourceEvent } from "../../records/source";
import type { Descriptor } from "../../sources/shared/contract";
import { unit } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { writePassages } from "../../test-data/write-passages";
import { readSpokenTurns } from "../../voice-server/voice-server-conversations";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, WATCH } from "../../voice-server/voice-store";
import { turnRef } from "../../voice-server/voice-turns";
import { deletionThreadReads } from "../life-thread/life-thread";
import { deleteFromMemoryAndTodoItems } from "./deletion-door";

// A deletion end to end, on made-up data: a voice turn's words cut in a recorded conversation, previewed, refused on a
// wrong digest, then written; and a chat message gone whole. What he loses is gone from every read of the words (the
// transcript, the unit read again, the facts, the index, the passages), before and after a night that re-read the day,
// with the copies in the source still there for a draft that must send exactly what he approved.

const DAY = "2026-10-14";
/** The day's record, and the three after it that were shown it (#4815). */
const DAY_RECORDS = [
  "day-record:2026-10-14",
  "day-record:2026-10-15",
  "day-record:2026-10-16",
  "day-record:2026-10-17",
];
const AT = "2026-10-14T09:00:00.000Z";
const AT2 = "2026-10-14T09:01:00.000Z";
const JOB = "job-1";
const TURN = turnRef(JOB, 0, AT);
const OLD_HASH = "0123456789abcdef";
const KIT = "person:test-kit";
const DIGEST = /^[0-9a-f]{16}$/;
const MADE_BY = {
  engine: "claude",
  model: "m",
  prompt: "p",
  run: "r",
} as const;
const ENGINE = "claude" as const;

const said = (text: string) => ({ speakerId: "speaker_0", text });

/** The voice server stand-in: one closed conversation of two turns, its transcript held apart as the voice server holds it. */
const WORDS = "Meet me at the pier at noon.";
/** Each word of `WORDS` with its milliseconds into the turn: the voice server's own timing of a turn's words. */
const TIMED = [
  [0, 1000, 5],
  [1000, 2000, 3],
  [2000, 3000, 3],
  [3000, 3500, 4],
  [3500, 4500, 5],
  [4500, 5500, 3],
  [5500, 6500, 5],
];

const fakeVoiceServer = () =>
  voiceServer({
    [`/transcription-jobs/${JOB}/transcript`]: () => ({
      turns: [said(WORDS), said("Bring the drawings.")],
    }),
    // The first turn's timings stop early: a span past them keeps its words and says the rest went unread.
    "/turns/clip": () => ({
      at: AT,
      audio: null,
      text: WORDS,
      until: "2026-10-14T09:00:05.000Z",
      words: TIMED,
    }),
  });

/** The caught-up watch store with that conversation: two turns, first at `AT`, nobody named. */
function recorded() {
  const store = openStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1", { endAt: AT2, startAt: AT })],
      turns: [
        { ...turnFixture(0, AT, null, null), endAt: AT2 },
        turnFixture(1, AT2, null, null),
      ],
    })
  );
  voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
  store.close();
}

/** One fact read from the turn's words, as extraction writes it. */
const fact = (id: string, unitHash: string) => ({
  area: null,
  at: AT,
  confidence: 1,
  date: DAY,
  id,
  importance: 2,
  madeBy: { engine: ENGINE, model: "m", prompt: "p", run: "r", unitHash },
  quote: "the pier",
  schemaVersion: 1 as const,
  source: { channel: "voice" as const, ref: TURN },
  speaker: "person:me",
  subjects: [],
  text: "He meets someone at the pier at noon.",
  type: "to_do" as const,
  tz: "Europe/Berlin",
  unit: "unit_0000000000aa",
  validFrom: null,
  validTo: null,
  when: null,
});

/** The files this test makes, removed at the end: the data repo is the tests' own copy, never his. */
const MADE = [
  join(PERSONAS, "test-kit.json"),
  join(HISTORIES, "test-kit.json"),
  join(SITUATIONS, "test-kit.json"),
  join(UNITS, `${DAY}.jsonl`),
  join(OBSERVATIONS, "2026-10.jsonl"),
];

afterAll(() => {
  for (const path of MADE) {
    rmSync(path, { force: true });
  }
  // What his word left: the tests' own deletions, which no other test may read.
  rmSync(CORRECTIONS, { force: true });
  rmSync(UNITS, { force: true, recursive: true });
  rmSync(OBSERVATIONS, { force: true, recursive: true });
  rmSync(WATCH, { force: true, recursive: true });
  rmSync(INDEX, { force: true });
});

test("a voice turn's words cut, then a message gone: gone from every read, the source's copy still there", async () => {
  const before = settings().sources;
  const server = fakeVoiceServer();
  setSettings({ sources: ["voice", "whatsapp"] });
  try {
    recorded();
    // His data: the day's conversation-day, the persona, history and situation of the person it is with, and one fact
    // read from the turn's words before the night reads the day again.
    await writeUnits(
      [DAY],
      [
        unit({
          date: DAY,
          end: AT2,
          hash: OLD_HASH,
          id: "unit_0000000000aa",
          key: "c1",
          people: [KIT],
          refs: [TURN],
          source: "voice",
          start: AT,
          title: "Conversation at 11:00",
        }),
      ]
    );
    mkdirSync(PERSONAS, { recursive: true });
    mkdirSync(HISTORIES, { recursive: true });
    mkdirSync(SITUATIONS, { recursive: true });
    await Bun.write(
      join(PERSONAS, "test-kit.json"),
      JSON.stringify({
        built: "2026-10-10T00:00:00.000Z",
        gist: "A carpenter who works early.",
        inputs: "a",
        lines: [],
        madeBy: MADE_BY,
        page: KIT,
        schemaVersion: 2,
      })
    );
    await Bun.write(
      join(HISTORIES, "test-kit.json"),
      JSON.stringify({ months: [], schemaVersion: 1, story: null })
    );
    await Bun.write(
      join(SITUATIONS, "test-kit.json"),
      JSON.stringify({
        built: "2026-10-10T00:00:00.000Z",
        inputs: "a",
        lines: [],
        madeBy: MADE_BY,
        page: KIT,
        schemaVersion: 1,
      })
    );
    const beforeFact = fact("obs_00000000000a", OLD_HASH);
    mkdirSync(OBSERVATIONS, { recursive: true });
    appendJsonl(join(OBSERVATIONS, "2026-10.jsonl"), Observation, [beforeFact]);
    expect(readPersona(KIT)?.page).toBe(KIT);
    expect(
      observationStatusOf(
        beforeFact,
        await readObservationStatusInputs(readCorrections())
      ).state
    ).toBe("active");

    // A chat message, as its source gives it: the copy a draft sends into.
    const chat = [
      {
        at: AT,
        chat: "120@g.us",
        chatName: "Team",
        fromMe: false,
        id: "S1",
        sender: "+66600000001",
        source: "whatsapp" as const,
        text: "meet at the pier",
      },
      {
        at: AT2,
        chat: "120@g.us",
        chatName: "Team",
        fromMe: false,
        id: "S2",
        sender: "+66600000001",
        source: "whatsapp" as const,
        text: "see you then",
      },
    ] as SourceEvent[];
    const source = { name: "whatsapp", read: () => chat };
    const window = { from: DAY, to: DAY };
    const range = dayRange(DAY, DAY);
    const readers = { whatsapp: () => chat };
    writePassages(chat, window, [], readers);
    expect((await chatHits("pier", range)).join("\n")).toContain(
      "meet at the pier"
    );
    // The night's index: his fact is searchable.
    await reindex();
    const texts = () =>
      readIndex((db) =>
        db
          .query<{ text: string }, []>("select text from observations")
          .all()
          .map((r) => r.text)
      ) ?? [];
    expect(texts().join("\n")).toContain("pier");

    // The preview: what he would lose, and the digest to repeat. Nothing is written.
    const ask = {
      cuts: [{ quote: "the pier", ref: TURN }],
      refs: [],
      said: "that goes",
    };
    const preview = await deleteFromMemoryAndTodoItems(
      ask,
      deletionThreadReads
    );
    expect("askAgain" in preview ? preview.confirm : "").toMatch(DIGEST);
    expect("reaches" in preview && preview.reaches.units).toEqual([
      "unit_0000000000aa",
    ]);
    // The persona, its history's month and its situation were shown the words, the day's records may repeat them, and his own page is shown everything: hidden until redone.
    expect("reaches" in preview && preview.reaches.shown).toEqual([
      `history:${KIT}:2026-10`,
      `persona:${KIT}`,
      `situation:${KIT}`,
      ...DAY_RECORDS,
      "situation:person:me",
    ]);
    expect(readCorrections().some((c) => c.kind === "deleted")).toBe(false);
    // A digest of another set writes nothing, and previews again.
    const wrong = await deleteFromMemoryAndTodoItems(
      {
        ...ask,
        confirm: "0".repeat(16),
      },
      deletionThreadReads
    );
    expect("askAgain" in wrong).toBe(true);
    expect(readCorrections().some((c) => c.kind === "deleted")).toBe(false);
    // Before the write, the words are still there.
    expect((await transcripts([{ jobId: JOB }])).get(JOB)?.[0]?.text).toContain(
      "pier"
    );

    const confirm = "reaches" in preview ? preview.confirm : "";
    const done = await deleteFromMemoryAndTodoItems(
      { ...ask, confirm },
      deletionThreadReads
    );
    // A cut leaves its line: what goes whole is nothing he named.
    expect("reindexed" in done && done.refs).toEqual([]);
    expect("reindexed" in done && done.reindexed).toBe(true);

    // The record: the places and the digest of what was there, the hash the unit had, and the reads shown it.
    const line = readCorrections().find(
      (c): c is Extract<Correction, { kind: "deleted" }> => c.kind === "deleted"
    );
    expect(line?.refs).toEqual([]);
    expect(line?.oldHashes).toEqual([OLD_HASH]);
    expect(line?.cuts.map((c) => [c.from, c.to])).toEqual([[11, 19]]);
    expect(line?.shown).toEqual([
      `history:${KIT}:2026-10`,
      `persona:${KIT}`,
      `situation:${KIT}`,
      ...DAY_RECORDS,
      "situation:person:me",
    ]);
    expect(line?.withSources).toBe(false);
    // His words could quote what he deleted: the record keeps their digest, never them.
    expect(line?.said).toMatch(DIGEST);
    expect(line?.said).not.toContain("that goes");

    // The words, once they come in: cut in the transcript, the day read again with the words as he deleted them.
    const cut = (await transcripts([{ jobId: JOB }])).get(JOB);
    // Its places hold, its words blank; nothing after it moved.
    expect(cut?.[0]?.text).toBe("Meet me at          at noon.");
    expect(cut?.[1]?.text).toBe("Bring the drawings.");
    expect(readUnitDays([DAY]).some((u) => u.hash === OLD_HASH)).toBe(false);
    // A derived read shown the words is hidden until it is redone.
    expect(readPersona(KIT)).toBeNull();
    // What was read from them is gone, never replaced: his fact was read under the hash the cut changed.
    const status = await readObservationStatusInputs(readCorrections());
    expect(observationStatusOf(beforeFact, status).state).toBe("deleted");
    // The index (the door rebuilt it) no longer holds it.
    expect(texts().join("\n")).not.toContain("pier");

    // A message gone whole: dropped by every read of the source, and still there for a draft that must send it.
    appendJsonl(CORRECTIONS, CorrectionSchema, [
      {
        at: AT,
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["msg:whatsapp|S1"],
        said: "that message too",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const readNow = deletedReadOf("whatsapp", source.read);
    expect(readNow(new Date(0)).map((e) => e.id)).toEqual(["S2"]);
    // Every reader of the sources' tables sees the message gone, `read_chat_history` among them: the table's read is guarded.
    const chatSource = {
      chatDays: 1,
      kind: "chat",
      label: "WhatsApp",
      name: "whatsapp",
      read: source.read,
    } as unknown as Descriptor;
    expect(
      readChatHistory(range, tablesOf([chatSource]).CHATS).events.map(
        (e) => e.id
      )
    ).toEqual(["S2"]);
    // A fact read from it again, under a new id and its unit's new hash, stays hidden: `withSources` false records that
    // the copies in the sources stay as they are, never that what memory reads from them comes back.
    const again = {
      ...fact("obs_00000000000b", "fedcba9876543210"),
      source: { channel: "whatsapp" as const, ref: "msg:whatsapp|S1" },
    };
    expect(
      observationStatusOf(
        again,
        await readObservationStatusInputs(readCorrections())
      ).state
    ).toBe("deleted");
    // A draft's own read is raw: his Send goes into the chat as he approved it.
    const sources = [
      { ...source, kind: "chat", label: "WhatsApp" },
    ] as unknown as Parameters<typeof wroteSince>[1];
    expect(
      wroteSince(
        [
          {
            draft: { channel: "whatsapp", chat: "120@g.us" },
            since: cursorAt(new Date(0)),
          },
        ],
        sources
      )[0]?.map((e) => e.id)
    ).toEqual(["S1", "S2"]);
    // The passages republished over the guarded read no longer hold its words.
    writePassages(readNow(new Date(0)), window, [], {
      whatsapp: () => readNow(new Date(0)),
    });
    expect((await chatHits("pier", range)).join("\n")).not.toContain("pier");

    // A call's span over that turn: its clip holds the voice server's words at places of its own, so a line he cut shows none.
    const page = await readFetch("c1", 0, 200, openStore, {
      at: AT,
      until: "2026-10-14T09:00:30.000Z",
    });
    expect(page).not.toContain("Meet me at");
    expect(page).not.toContain("the pier");

    // A unit gone whole: `fetch` opens nothing of it any more.
    appendJsonl(CORRECTIONS, CorrectionSchema, [
      {
        at: AT,
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["unit_0000000000aa"],
        said: "that day goes",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    expect(await readFetch("unit_0000000000aa")).toContain("no unit");
  } finally {
    server.close();
    setSettings({ sources: before });
  }
});

test("a chapter unit is never read again: a deletion names its turn, never its hash", async () => {
  const before = settings().sources;
  const server = fakeVoiceServer();
  setSettings({ sources: ["voice"] });
  try {
    recorded();
    // A chapter as the voice server stored it before conversation-days: its own summary, and a hash no read ever rebuilds.
    const chapter = "unit_0000000000bb";
    const chapterHash = "aaaaaaaaaaaaaaaa";
    await writeUnits(
      [DAY],
      [
        unit({
          date: DAY,
          end: AT2,
          hash: chapterHash,
          id: chapter,
          key: "c1",
          refs: [TURN],
          source: "voice",
          start: AT,
          summary: "A chapter about the pier.",
          title: "Chapter 1",
        }),
      ]
    );
    const ofChapter = (id: string, ref: string) => ({
      id,
      ref,
      unit: chapter,
      unitHash: chapterHash,
    });
    const ask = { refs: [TURN], said: "that turn goes" };
    const preview = await deleteFromMemoryAndTodoItems(
      ask,
      deletionThreadReads
    );
    const confirm = "reaches" in preview ? preview.confirm : "";
    await deleteFromMemoryAndTodoItems(
      { ...ask, confirm },
      deletionThreadReads
    );

    const line = readCorrections().findLast(
      (c): c is Extract<Correction, { kind: "deleted" }> => c.kind === "deleted"
    );
    // The chapter's hash is never hidden: chapters are never read again, so every fact of it would be gone for good.
    expect(line?.oldHashes).toEqual([]);
    const d = deletionsOf(readCorrections());
    // Only what cites the deleted turn goes; the chapter's other facts stand.
    expect(isDeleted(ofChapter("obs_00000000000c", TURN), d)).toBe(true);
    expect(isDeleted(ofChapter("obs_00000000000d", "c1"), d)).toBe(false);
  } finally {
    server.close();
    setSettings({ sources: before });
  }
});

// Regression case: deleted-chapter-forgotten (its stored row went with it, so Life no longer knew which conversation it was).
test("deleted-chapter-forgotten: a chapter deleted whole keeps its row, leaves every read, is not built again and hides its summary", async () => {
  const before = settings().sources;
  const server = fakeVoiceServer();
  setSettings({ sources: ["voice"] });
  const where = join(SITUATIONS, "..", "chapter-replies");
  try {
    rmSync(CORRECTIONS, { force: true });
    recorded();
    const chapter = "unit_0000000000bc";
    await writeUnits(
      [DAY],
      [
        unit({
          date: DAY,
          end: AT2,
          hash: "aaaaaaaaaaaaaaab",
          id: chapter,
          key: "c1",
          refs: [TURN],
          source: "voice",
          start: AT,
          summary: "A chapter about the pier.",
          title: "Chapter 1",
        }),
      ]
    );
    await reindex();
    const store = openStore();
    const keys = readSpokenTurns(store, new Map()).map(turnKey);
    store.close();
    expect(keys).toHaveLength(2);
    storeReply(
      {
        at: new Date(Date.now() - 1000).toISOString(),
        madeBy: { ...MADE_BY, prompt: READS.conversation_summary.prompt },
        messages: keys,
        promptDigest: "0123456789abcdef",
        read: "conversation_summary",
        reply: { doubts: [], quotes: [], subjects: [], summary: "The pier." },
        schemaVersion: 1,
        starts: [0],
      },
      AT,
      where
    );
    expect(await currentSummaries(undefined, where)).toHaveLength(1);

    const ask = { refs: [chapter], said: "that chapter goes" };
    const preview = await deleteFromMemoryAndTodoItems(
      ask,
      deletionThreadReads
    );
    const confirm = "reaches" in preview ? preview.confirm : "";
    await deleteFromMemoryAndTodoItems(
      { ...ask, confirm },
      deletionThreadReads
    );

    expect(readRawUnitsByIds([chapter]).map((u) => u.id)).toEqual([chapter]);
    const shownUnits = () => readUnitDays([DAY]).map((u) => u.id);
    expect(shownUnits()).toEqual([]);
    expect(await currentSummaries(undefined, where)).toEqual([]);
    // The watcher's own write neither builds the conversation again nor drops the row.
    const again = openStore();
    await syncVoiceUnits(again, new Date(AT));
    again.close();
    expect(shownUnits()).toEqual([]);
    expect(readRawUnitsByIds([chapter])).toHaveLength(1);
    setSettings({ sources: [] });
    expect(await currentSummaries(undefined, where)).toEqual([]);
  } finally {
    server.close();
    rmSync(where, { force: true, recursive: true });
    rmSync(CORRECTIONS, { force: true });
    setSettings({ sources: before });
  }
});

// Regression case: deleted-unit-never-rebuilt (the watcher and the night built it again from its turns, for their models to read).
test("deleted-unit-never-rebuilt: a conversation-day deleted whole is not built again by the watcher, its arrival reads or a gather", async () => {
  const before = settings().sources;
  const server = fakeVoiceServer();
  setSettings({ sources: ["voice"] });
  try {
    rmSync(CORRECTIONS, { force: true });
    rmSync(UNITS, { force: true, recursive: true });
    recorded();
    const id = voiceUnitId("c1", DAY);
    const sync = async () => {
      const store = openStore();
      await syncVoiceUnits(store, new Date(AT));
      store.close();
    };
    const truth = await loadTruth();
    const built = async () => ({
      arrival: (await readRecentVoice(DAY, truth)).built.map((b) => b.unit.id),
      gathered: (
        await gather({ from: DAY, to: DAY }, { resolve: () => null, truth })
      ).built.map((b) => b.unit.id),
    });
    await sync();
    await reindex();
    expect(await built()).toEqual({ arrival: [id], gathered: [id] });

    const ask = { refs: [id], said: "that talk goes" };
    const preview = await deleteFromMemoryAndTodoItems(
      ask,
      deletionThreadReads
    );
    await deleteFromMemoryAndTodoItems(
      { ...ask, confirm: "reaches" in preview ? preview.confirm : "" },
      deletionThreadReads
    );
    expect(await built()).toEqual({ arrival: [], gathered: [] });
    await sync();
    expect(readUnitDays([DAY])).toEqual([]);
    expect(readRawUnitDays([DAY]).map((u) => u.id)).toEqual([id]);
  } finally {
    server.close();
    rmSync(CORRECTIONS, { force: true });
    setSettings({ sources: before });
  }
});

// Regression case: addons-delete-while-off (deleting words while personas/histories are off must still hide their stored files once turned back on).
test("addons-delete-while-off: deleting while personas and histories are off still hides their stored files when turned back on", async () => {
  const prevSources = settings().sources;
  const prevPersonal = settings().personal;
  const server = fakeVoiceServer();
  setSettings({ personal: null, sources: ["voice"] });
  try {
    rmSync(CORRECTIONS, { force: true });
    recorded();
    await writeUnits(
      [DAY],
      [
        unit({
          date: DAY,
          end: AT2,
          hash: OLD_HASH,
          id: "unit_0000000000cc",
          key: "c1",
          people: [KIT],
          refs: [TURN],
          source: "voice",
          start: AT,
          title: "Conversation at 11:00",
        }),
      ]
    );
    mkdirSync(PERSONAS, { recursive: true });
    mkdirSync(HISTORIES, { recursive: true });
    await Bun.write(
      join(PERSONAS, "test-kit.json"),
      JSON.stringify({
        built: "2026-10-15T00:00:00.000Z",
        gist: "A carpenter who works early.",
        inputs: "a",
        lines: [],
        madeBy: MADE_BY,
        page: KIT,
        schemaVersion: 2,
      })
    );
    await Bun.write(
      join(HISTORIES, "test-kit.json"),
      JSON.stringify({
        months: [
          {
            built: "2026-10-15T00:00:00.000Z",
            inputs: "a",
            madeBy: MADE_BY,
            month: "2026-10",
            parts: [{ quotes: [], summary: "Met at the pier." }],
          },
        ],
        schemaVersion: 1,
        story: null,
      })
    );
    // Delete the turn while BOTH personas and histories are OFF.
    const ask = { refs: [TURN], said: "remove the pier talk" };
    const preview = await deleteFromMemoryAndTodoItems(
      ask,
      deletionThreadReads
    );
    if (!("confirm" in preview)) {
      throw new Error("expected deletion preview");
    }
    expect(preview.reaches.shown).toContain(personaShownKeyOf(KIT));
    expect(preview.reaches.shown).toContain(historyShownKeyOf(KIT, "2026-10"));
    await deleteFromMemoryAndTodoItems(
      { ...ask, confirm: preview.confirm },
      deletionThreadReads
    );

    // Turn both add-ons back ON: neither the persona nor the October history month may resurface.
    setSettings({
      personal: { histories: { from: "2024-01" }, personas: {} },
    });
    expect(readPersona(KIT)).toBeNull();
    expect(readHistory(KIT).months).toEqual([]);
  } finally {
    server.close();
    setSettings({ personal: prevPersonal ?? null, sources: prevSources });
  }
});
