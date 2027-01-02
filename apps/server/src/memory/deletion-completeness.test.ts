import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { clock, HOUR } from "../core/clock";
import { appendJsonl } from "../core/jsonl";
import { OWNER_DATA_DIR } from "../core/paths";
import { setSettings, settings } from "../core/settings";
import { Correction } from "../records/correction";
import type { Episode } from "../records/episode";
import type { Observation } from "../records/observation";
import { madeBy, unit } from "../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
} from "../test-data/store-fixtures";
import { voiceDbOf } from "../test-data/voice-store-test-db";
import { apply } from "../voice-server/voice-server-feed";
import { openStore, WATCH } from "../voice-server/voice-store";
import { turnRef } from "../voice-server/voice-turns";
import { readCorrections } from "./corrections/corrections";
import type { Deletions } from "./corrections/deletions";
import {
  dependentsOf,
  NO_DELETIONS,
  shownKeyOf,
} from "./corrections/deletions";
import { recordCorrections } from "./corrections/record-corrections";
import { episodesNow } from "./corrections/status-folds";
import { syncCorrectionRefsInDb, withMemoryStore } from "./index/memory-store";
import {
  findIndexedObservation,
  findRef,
  findTurn,
  readsOnce,
} from "./lookups/find-refs";
import { readFetch } from "./lookups/words";
import { readSubmittedRequestIdsForRefs } from "./owner-requests/owner-request-store";
import {
  OWNER_REQUESTS,
  SubmittedRequestEvent,
} from "./owner-requests/submitted-request-events";
import {
  CARD_FOLD,
  cardRestsOnRefsOf,
  isHiddenByDeletion,
} from "./owner-requests/submitted-request-state";
import { pages } from "./pages/pages";
import { person } from "./reads/read-person-page";
import { latest } from "./search/index-rows";
import { reindex } from "./search/index-writer";
import { search, shownVoiceHitsOf } from "./search/search";
import {
  CORRECTIONS,
  EPISODES,
  EXTRACTED,
  INDEX,
  OBSERVATIONS,
  pagePath,
  UNITS,
} from "./store/memory-paths";
import { localTime } from "./time/zone-store";
import { voiceUnitId } from "./units/unit-ids";

const cleanupPaths = [
  CORRECTIONS,
  EPISODES,
  EXTRACTED,
  INDEX,
  `${INDEX}-wal`,
  `${INDEX}-shm`,
  OBSERVATIONS,
  OWNER_REQUESTS,
  UNITS,
  WATCH,
];

const clean = () => {
  for (const p of cleanupPaths) {
    rmSync(p, { force: true, recursive: true });
  }
};

afterEach(() => {
  clean();
});

const appendDeletion = (
  over: Partial<Extract<Correction, { kind: "deleted" }>> = {}
) => {
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: "2026-10-14T11:00:00.000Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
      ...over,
    },
  ]);
};

const makeEpisode = (over: Partial<Episode> = {}): Episode => ({
  copies: [],
  day: "2026-10-14",
  end: "2026-10-14 10:30",
  id: "ep_0000000000a1",
  importance: 3,
  madeBy: { ...madeBy, run: "2026-10-14T10-00-00.000Z" },
  people: [{ ref: "person:test-ana", role: "with" }],
  place: "Secret Harbor Cafe",
  schemaVersion: 1,
  start: "2026-10-14 10:00",
  title: "Secret harbor negotiation",
  units: ["unit_0000000000a1", "unit_0000000000a2"],
  what: "Discussed the confidential harbor lease.",
  within: null,
  ...over,
});

const makeObs = (over: Partial<Observation> = {}): Observation => ({
  about: "person:test-ana",
  area: null,
  at: "2026-10-14T10:05:00.000Z",
  confidence: 0.95,
  date: "2026-10-14",
  id: "obs_0000000000f1",
  importance: 3,
  madeBy: { ...madeBy, unitHash: "1111111111111111" },
  modality: "fact",
  quote: "Bring the emerald ledger",
  schemaVersion: 1,
  source: { channel: "whatsapp", ref: "m-emerald" },
  speaker: "person:test-ana",
  subjects: ["person:test-ana"],
  text: "Ana asked to bring the emerald ledger.",
  type: "news",
  tz: "UTC",
  unit: "unit_0000000000f1",
  validFrom: "2026-10-14",
  validTo: null,
  when: null,
  ...over,
});

test("P0-1: shownVoiceHitsOf drops hits covered by deleted voice day-units, chapter units, and voice episodes", async () => {
  clean();
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(EPISODES, { recursive: true });

  const chUnit = unit({
    date: "2026-10-14",
    end: "2026-10-14T10:15:00.000Z",
    id: "unit_00000000c001",
    key: "conv-chapter",
    refs: ["job-ch:1@2026-10-14T10:05:00.000Z"],
    source: "voice",
    start: "2026-10-14T10:00:00.000Z",
  });
  const epUnit = unit({
    date: "2026-10-14",
    end: "2026-10-14T10:40:00.000Z",
    id: "unit_00000000e001",
    key: "conv-ep",
    refs: ["job-ep:0@2026-10-14T10:20:00.000Z"],
    source: "voice",
    start: "2026-10-14T10:18:00.000Z",
  });
  writeFileSync(
    join(UNITS, "2026-10-14.jsonl"),
    `${[chUnit, epUnit].map((u) => JSON.stringify(u)).join("\n")}\n`
  );
  const voiceEp = makeEpisode({
    end: localTime("2026-10-14T10:40:00.000Z"),
    id: "ep_0000000000e1",
    start: localTime("2026-10-14T10:18:00.000Z"),
    units: [epUnit.id],
  });
  writeFileSync(
    join(EPISODES, "2026-10-14.jsonl"),
    `${JSON.stringify(voiceEp)}\n`
  );
  await reindex();

  const hits = [
    {
      capturedFrom: "2026-10-14T09:05:00.000Z",
      conversationId: "conv-day",
      firstTurn: 0,
      jobId: "job-day",
      lastTurn: 0,
      text: "day-unit-hit",
    },
    {
      capturedFrom: "2026-10-14T10:00:00.000Z",
      conversationId: "conv-chapter",
      firstTurn: 0,
      jobId: "job-ch",
      lastTurn: 2,
      text: "chapter-unit-hit",
    },
    {
      capturedFrom: "2026-10-14T10:20:00.000Z",
      conversationId: "conv-ep",
      firstTurn: 0,
      jobId: "job-ep",
      lastTurn: 0,
      text: "episode-hit",
    },
    {
      capturedFrom: "2026-10-14T12:00:00.000Z",
      conversationId: "conv-keep",
      firstTurn: 0,
      jobId: "job-keep",
      lastTurn: 0,
      text: "kept-hit",
    },
  ];

  const deletedDayUnit = voiceUnitId("conv-day", "2026-10-14");
  const d: Deletions = {
    ...NO_DELETIONS,
    refs: new Set([deletedDayUnit, chUnit.id, voiceEp.id]),
  };
  expect(shownVoiceHitsOf(hits, d).map((h) => h.text)).toEqual(["kept-hit"]);

  // Multi-turn passage starting before a deleted episode on the same conversation fails closed
  // (turns > firstTurn lack timestamps), while a single-turn hit strictly outside the episode survives.
  const straddleHits = [
    {
      capturedFrom: "2026-10-14T10:10:00.000Z",
      conversationId: "conv-ep",
      firstTurn: 0,
      jobId: "job-ep-straddle",
      lastTurn: 2,
      text: "straddles-into-deleted-ep",
    },
    {
      capturedFrom: "2026-10-14T10:10:00.000Z",
      conversationId: "conv-ep",
      firstTurn: 0,
      jobId: "job-ep-straddle",
      lastTurn: 0,
      text: "single-turn-before-ep",
    },
  ];
  expect(shownVoiceHitsOf(straddleHits, d).map((h) => h.text)).toEqual([
    "single-turn-before-ep",
  ]);
});

test("P0-2: fetch, findTurn, findRef, and person evidence timeline hide turns/conversations covered by deleted voice units and episodes", async () => {
  clean();
  const prevSources = settings().sources;
  setSettings({ sources: ["voice"] });
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(EPISODES, { recursive: true });

  const t0At = "2026-10-14T10:00:00.000Z";
  const t1At = "2026-10-14T10:20:00.000Z";
  const ch1 = unit({
    date: "2026-10-14",
    end: "2026-10-14T10:10:00.000Z",
    id: "unit_00000000f001",
    key: "c-voicedel",
    refs: [turnRef("job-vd", 0, t0At)],
    source: "voice",
    start: t0At,
  });
  const ch2 = unit({
    date: "2026-10-14",
    end: "2026-10-14T10:30:00.000Z",
    id: "unit_00000000f002",
    key: "c-voicedel",
    refs: [turnRef("job-vd", 1, t1At)],
    source: "voice",
    start: t1At,
  });
  writeFileSync(
    join(UNITS, "2026-10-14.jsonl"),
    `${[ch1, ch2].map((u) => JSON.stringify(u)).join("\n")}\n`
  );
  const ep2 = makeEpisode({
    end: localTime("2026-10-14T10:30:00.000Z"),
    id: "ep_00000000f002",
    start: localTime("2026-10-14T10:18:00.000Z"),
    units: [ch2.id],
  });
  writeFileSync(join(EPISODES, "2026-10-14.jsonl"), `${JSON.stringify(ep2)}\n`);
  await reindex();

  const server = voiceServer({
    "/transcription-jobs/job-vd/transcript": () => ({
      turns: [
        { speakerId: "speaker_0", text: "Secret chapter one phrase" },
        { speakerId: "speaker_1", text: "Visible chapter two phrase" },
      ],
    }),
  });
  const store = openStore();
  apply(
    store,
    pageFixture({
      conversations: [
        conversation("c-voicedel", { endAt: t1At, startAt: t0At }),
      ],
      turns: [
        {
          ...turnFixture(0, t0At, "vp-ana", "Ana"),
          conversationId: "c-voicedel",
          jobId: "job-vd",
        },
        {
          ...turnFixture(1, t1At, "vp-ana", "Ana"),
          conversationId: "c-voicedel",
          jobId: "job-vd",
        },
      ],
    })
  );
  voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
  store.close();

  try {
    // Delete ch1 only: turn 0 vanishes from fetch & findTurn, while turn 1 stays reachable at adjusted offset 0.
    appendDeletion({ refs: [ch1.id] });

    const page = await readFetch("c-voicedel");
    expect(page).not.toContain("Secret chapter one phrase");
    expect(page).toContain("Visible chapter two phrase");
    expect(page).toContain("1–1 of 1");

    const ref0 = turnRef("job-vd", 0, t0At);
    const ref1 = turnRef("job-vd", 1, t1At);
    expect(
      (await findTurn(ref0, { jobId: "job-vd", turnIndex: 0 })).found
    ).toBe(false);
    const found1 = await findTurn(ref1, { jobId: "job-vd", turnIndex: 1 });
    expect(found1).toMatchObject({ found: true, place: { offset: 0 } });
    const fetchedTurn1 = await readFetch(ref1);
    expect(fetchedTurn1).toContain("Visible chapter two phrase");
    expect(fetchedTurn1).not.toContain("Secret chapter one phrase");

    // Now delete ep2 covering ch2 as well: conversation has no visible turns left across fetch, findRef, and person evidence.
    appendDeletion({
      at: "2026-10-14T11:05:00.000Z",
      refs: [ep2.id],
    });
    const afterAll = await readFetch("c-voicedel");
    expect(afterAll).not.toContain("Visible chapter two phrase");
    expect(afterAll).toContain("nothing found");
    expect(
      (await findTurn(ref1, { jobId: "job-vd", turnIndex: 1 })).found
    ).toBe(false);
    expect(
      (await findRef({ id: "c-voicedel", kind: "conversation" }, readsOnce()))
        .found
    ).toBe(false);

    // Person evidence timeline for a speaker only heard in c-voicedel hides the deleted conversation.
    const evidence = await person("Ana", { part: "evidence" });
    expect(JSON.stringify(evidence)).not.toContain("c-voicedel");
  } finally {
    server.close();
    setSettings({ sources: prevSources });
  }
});

test("P0-3: episodesNow hides stale episodes until redone and syncCorrectionRefsInDb marks episode:<id> dirty for reindex", async () => {
  clean();
  mkdirSync(EPISODES, { recursive: true });
  mkdirSync(UNITS, { recursive: true });

  const u1 = unit({ date: "2026-10-14", id: "unit_0000000000a1" });
  const u2 = unit({ date: "2026-10-14", id: "unit_0000000000a2" });
  writeFileSync(
    join(UNITS, "2026-10-14.jsonl"),
    `${[u1, u2].map((u) => JSON.stringify(u)).join("\n")}\n`
  );
  const ep = makeEpisode();
  writeFileSync(join(EPISODES, "2026-10-14.jsonl"), `${JSON.stringify(ep)}\n`);
  await reindex();

  // Indexed before deletion.
  withMemoryStore((db) => {
    expect(
      db
        .query<{ id: string }, [string]>(
          "select id from searched_texts where id = ?"
        )
        .get(ep.id)
    ).toEqual({ id: ep.id });
  });

  // Deleting a message inside u1 marks shown: ["episode:ep_..."] without deleting every unit of the episode.
  appendDeletion({
    at: "2026-10-14T11:00:00.000Z",
    refs: ["msg:whatsapp|m1"],
    shown: [shownKeyOf.episode(ep.id)],
  });

  const corrections = readCorrections();
  // Default read hides stale prose; callers that strip prose explicitly opt in with includeStale.
  expect(episodesNow([ep], corrections)).toEqual([]);
  expect(
    episodesNow([ep], corrections, { includeStale: true }).map((m) => m.id)
  ).toEqual([ep.id]);

  // syncCorrectionRefsInDb marks the episode dirty under kind = 'episode'.
  withMemoryStore((db) => {
    db.run("delete from index_dirty");
    syncCorrectionRefsInDb(db);
    const dirty = db
      .query<{ id: string; kind: string }, []>(
        "select kind, id from index_dirty where kind = 'episode'"
      )
      .all();
    expect(dirty).toEqual([{ id: ep.id, kind: "episode" }]);
  });

  // Reindex drops the stale episode from searched_texts, episode_days, and search_hashes.
  await reindex();
  withMemoryStore((db) => {
    expect(
      db.query("select 1 from searched_texts where id = ?").get(ep.id)
    ).toBeNull();
    expect(
      db.query("select 1 from episode_days where episode = ?").get(ep.id)
    ).toBeNull();
    expect(
      db.query("select 1 from search_hashes where id = ?").get(ep.id)
    ).toBeNull();
  });

  // Once redone with a newer run timestamp, the episode shows again.
  const redone = makeEpisode({
    madeBy: { ...madeBy, run: "2026-10-14T12-00-00.000Z" },
    title: "Harbor meeting",
    what: "Met at the harbor.",
  });
  expect(episodesNow([ep, redone], corrections).map((m) => m.title)).toEqual([
    "Harbor meeting",
  ]);
});

test("P1-4: oldHashes-invalidated observations are hidden live on read and marked dirty on sync", async () => {
  clean();
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(OBSERVATIONS, { recursive: true });

  const u = unit({
    date: "2026-10-14",
    hash: "1111111111111111",
    id: "unit_0000000000f1",
    source: "whatsapp",
  });
  const obs = makeObs();
  writeFileSync(join(UNITS, "2026-10-14.jsonl"), `${JSON.stringify(u)}\n`);
  writeFileSync(
    join(OBSERVATIONS, "2026-10.jsonl"),
    `${JSON.stringify(obs)}\n`
  );
  writeFileSync(
    EXTRACTED,
    `${JSON.stringify({
      at: "2026-10-14T10:10:00.000Z",
      observations: 1,
      prompt: "p",
      run: "r1",
      schemaVersion: 1,
      unit: u.id,
      unitHash: "1111111111111111",
    })}\n`
  );
  await reindex();

  // Visible before deletion.
  expect(findIndexedObservation(obs.id)?.id).toBe(obs.id);

  // Append a deletion naming ONLY oldHashes (no direct obs/unit/source ref).
  appendDeletion({
    oldHashes: ["1111111111111111"],
    refs: ["msg:whatsapp|other-deleted-line"],
  });

  // Hidden live before any reindex: findIndexedObservation, latest (COLUMNS), and search.
  expect(findIndexedObservation(obs.id)).toBeUndefined();
  withMemoryStore((db) => {
    expect(latest(db, "where o.date = ?", "2026-10-14")).toEqual([]);
  });
  const searched = await search("emerald", {}, () => []);
  expect(searched).not.toContain("emerald ledger");

  // syncCorrectionRefsInDb marks the observation dirty via observation_lines.made_hash.
  withMemoryStore((db) => {
    syncCorrectionRefsInDb(db);
    const dirty = db
      .query<{ id: string; kind: string }, []>(
        "select kind, id from index_dirty where kind = 'observation'"
      )
      .all();
    expect(dirty).toContainEqual({ id: obs.id, kind: "observation" });
  });

  // Reindex purges the observation from the projected table.
  await reindex();
  withMemoryStore((db) => {
    expect(
      db.query("select 1 from observations where id = ?").get(obs.id)
    ).toBeNull();
  });
});

test("P1-5: deleting a matter reaches and hides open owner-request cards whose subject is a step ref", () => {
  clean();
  const now = new Date("2026-11-18T09:00:00.000Z");
  const cardId = "dec_111111111111";
  const matterId = "matter_111111111111";
  const stepRef = "obs_000011111111";

  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    {
      asker: "planner",
      at: now.toISOString(),
      context: "Ready to proceed on the step.",
      deadline: new Date(now.getTime() + 24 * HOUR).toISOString(),
      id: cardId,
      kind: "asked",
      links: [],
      matter: matterId,
      onSilence: "wait",
      options: [
        { id: "yes", label: "Proceed" },
        { id: "wait", label: "Wait" },
      ],
      question: "Proceed now?",
      schemaVersion: 3,
      subject: stepRef,
      title: "Step approval",
    },
  ]);

  expect(readSubmittedRequestIdsForRefs([matterId], CARD_FOLD)).toContain(
    cardId
  );
  const card = {
    context: "Ready to proceed on the step.",
    draft: undefined,
    id: cardId,
    matter: matterId,
    origin: undefined,
    subject: stepRef,
  };
  expect(cardRestsOnRefsOf(card)).toContain(matterId);
  expect(isHiddenByDeletion(new Set([matterId]), card)).toBe(true);
  expect(
    dependentsOf([matterId], {
      cards: [{ id: card.id, refs: cardRestsOnRefsOf(card), subject: stepRef }],
      matters: [{ id: matterId, steps: [stepRef] }],
      observations: [],
      shown: [],
      todoItems: [],
      units: [],
    }).cards
  ).toEqual([cardId]);
});

test("P2-10: pages() refuses to write or advance cursor when a deletion lands mid-run", async () => {
  clean();
  Bun.spawnSync(["git", "init", "-q", OWNER_DATA_DIR]);
  const areas = join(OWNER_DATA_DIR, "truth", "areas.yaml");
  writeFileSync(
    areas,
    "schemaVersion: 1\nareas:\n  - { id: terrace, name: Terrace }\n  - { id: garden, name: Garden }\n"
  );
  mkdirSync(OBSERVATIONS, { recursive: true });
  mkdirSync(UNITS, { recursive: true });
  const obs1: Observation = {
    area: "terrace",
    at: "2026-10-20T10:00:00.000Z",
    confidence: 1,
    date: "2026-10-20",
    id: "obs_0000000000e1",
    importance: 2,
    madeBy: { ...madeBy, unitHash: "0123456789abcdef" },
    quote: "Paint the terrace",
    schemaVersion: 1,
    source: { channel: "notes", ref: "n:0" },
    speaker: "person:me",
    subjects: [],
    text: "Plan to paint the terrace.",
    type: "news",
    tz: "UTC",
    unit: "unit_0000000000d1",
    validFrom: null,
    validTo: null,
    when: null,
  };
  const obs2: Observation = {
    ...obs1,
    area: "garden",
    id: "obs_0000000000e2",
    quote: "Trim the garden hedge",
    text: "Plan to trim the garden hedge.",
  };
  writeFileSync(
    join(OBSERVATIONS, "2026-10.jsonl"),
    `${[obs1, obs2].map((o) => JSON.stringify(o)).join("\n")}\n`
  );
  writeFileSync(
    join(UNITS, "2026-10-20.jsonl"),
    `${JSON.stringify(unit({ date: "2026-10-20", id: obs1.unit, source: "notes" }))}\n`
  );
  writeFileSync(
    EXTRACTED,
    `${JSON.stringify({
      at: "2026-10-20T10:00:00.000Z",
      observations: 2,
      prompt: "p",
      run: "r1",
      schemaVersion: 1,
      unit: obs1.unit,
      unitHash: "0123456789abcdef",
    })}\n`
  );

  const terrace = pagePath("area:terrace");
  const garden = pagePath("area:garden");
  rmSync(terrace, { force: true });
  rmSync(garden, { force: true });
  const llm = await import("../models/llm");
  let deletedOnce = false;
  const ask = spyOn(llm, "askOnce").mockImplementation(() => {
    if (!deletedOnce) {
      deletedOnce = true;
      // Deletion lands after pages() started its run (now) and before writeWhole.
      appendDeletion({
        at: new Date(clock().getTime() + 60_000).toISOString(),
        refs: ["msg:whatsapp|unrelated-mid-call"],
      });
    }
    return Promise.resolve(JSON.parse("{}"));
  });
  try {
    const first = await pages({ recordCorrections });
    expect(first.failed).toBe(2);
    // Second area refused before calling the LLM once deletion landed mid-run.
    expect(ask).toHaveBeenCalledTimes(1);
    expect(existsSync(terrace)).toBe(false);
    expect(existsSync(garden)).toBe(false);

    // Cursor did not advance during the refused run: a subsequent run still processes both areas.
    ask.mockClear();
    rmSync(CORRECTIONS, { force: true });
    const second = await pages({ recordCorrections });
    expect(second.failed).toBe(0);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(existsSync(terrace)).toBe(true);
    expect(existsSync(garden)).toBe(true);

    // Empty/skipped run with a deletion stamped >= now closes cleanly without throwing or deleting orphans.
    const orphan = pagePath("area:orphan");
    writeFileSync(orphan, "# Orphan\n");
    appendDeletion({
      at: new Date(clock().getTime() + 60_000).toISOString(),
      refs: ["msg:whatsapp|empty-run-deletion"],
    });
    const third = await pages({ recordCorrections });
    expect(third.failed).toBe(0);
    expect(existsSync(orphan)).toBe(true);
    rmSync(orphan, { force: true });
  } finally {
    ask.mockRestore();
    writeFileSync(areas, "schemaVersion: 1\nareas: []\n");
    rmSync(terrace, { force: true });
    rmSync(garden, { force: true });
    rmSync(join(OWNER_DATA_DIR, ".git"), { force: true, recursive: true });
  }
});
