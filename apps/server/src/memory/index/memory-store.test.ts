import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { DAY, HOUR } from "../../core/clock";
import type { Correction } from "../../records/correction";
import type { Episode } from "../../records/episode";
import type { LedgerEntry } from "../../records/ledger-entry";
import type { Observation } from "../../records/observation";
import { madeBy, unit } from "../../test-data/record-fixtures";
import { observationsAheadOf } from "../appointments/build-appointments";
import { episodesNow } from "../corrections/status-folds";
import { readEpisodeFiles } from "../episodes/read-episodes";
import { OWNER } from "../identity/read-truth";
import {
  readLedgerAskById,
  readLedgerForTodoPrefix,
  readLedgerNearDay,
} from "../ledger/ledger-store";
import { readLedger } from "../ledger/read-ledger";
import { observationsNow } from "../observations/observations-now";
import {
  submitOwnerRequest,
  withdrawRequestsForDeletedSources,
} from "../owner-requests/submit-owner-request";
import { OWNER_REQUESTS } from "../owner-requests/submitted-request-events";
import { readAll } from "../owner-requests/submitted-request-state";
import {
  agentQuestionsNow,
  readOpenSubmittedRequests,
  readSubmittedRequestById,
  readSubmittedRequestsForRefs,
} from "../owner-requests/submitted-requests";
import { peopleReadsOf } from "../people/people-reads";
import { readPeople } from "../people/read-people";
import {
  CORRECTIONS,
  EPISODES,
  EXTRACTED,
  INDEX,
  LEDGER,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNITS,
} from "../store/memory-paths";
import {
  readEpisodesByIds,
  readEpisodesOverlapping,
  readObservationsAhead,
  readObservationsByIds,
  readObservationsForDays,
  readObservationsForExtract,
  readObservationsInRange,
  readRecentEpisodesForPeople,
  readStepObservations,
} from "./memory-reads";
import {
  readUnitQuoteDaysIndexed,
  syncObservationsInDb,
  syncUnitsInDb,
  withMemoryStore,
} from "./memory-store";

const NOW = new Date("2031-07-10T10:00:00.000Z");

const makeEpisode = (over: Partial<Episode> = {}): Episode => ({
  copies: [],
  day: "2031-07-05",
  end: "2031-07-05 21:00",
  id: "ep_000000000001",
  importance: 2,
  madeBy,
  people: [{ ref: "person:test-ana", role: "with" }],
  place: null,
  schemaVersion: 1,
  start: "2031-07-05 19:00",
  title: "Bakery dinner",
  units: ["unit_000000000001"],
  what: "Dinner with Ana.",
  within: null,
  ...over,
});

const makeObs = (over: Partial<Observation> = {}): Observation => ({
  about: "person:test-ana",
  area: null,
  at: "2031-07-05T19:30:00.000Z",
  confidence: 0.9,
  date: "2031-07-05",
  id: "obs_000000000001",
  importance: 2,
  madeBy: { ...madeBy, unitHash: "0000000000000001" },
  modality: "fact",
  quote: "bringing sourdough",
  schemaVersion: 1,
  source: { channel: "whatsapp", ref: "w1" },
  speaker: "person:test-ana",
  subjects: ["person:test-ana"],
  text: "Ana is bringing sourdough.",
  type: "news",
  tz: "Europe/Paris",
  unit: "unit_000000000001",
  validFrom: "2031-07-05",
  validTo: null,
  when: null,
  ...over,
});

const makeLedger = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  after: { title: "Buy yeast" },
  at: "2031-07-05T10:00:00.000Z",
  before: {},
  id: "entry_000000000001",
  kind: "add",
  result: "ok",
  schemaVersion: 1,
  target: "rem:todo-1",
  via: "session",
  why: "owner asked",
  ...over,
});

test("case quote-day-index: unit_quotes in index.sqlite tracks quoted refs incrementally and rebuilds on corruption", () => {
  const u1 = unit({
    date: "2031-07-01",
    id: "unit_203107010001",
    quotes: ["m1"],
    source: "whatsapp",
  });
  const u2 = unit({
    date: "2031-07-04",
    id: "unit_203107040001",
    quotes: ["m1", "m2"],
    source: "whatsapp",
  });
  const staleQuotes = join(dirname(INDEX), "unit-quotes.sqlite");
  try {
    mkdirSync(UNITS, { recursive: true });
    writeFileSync(join(UNITS, "2031-07-01.jsonl"), `${JSON.stringify(u1)}\n`);
    writeFileSync(join(UNITS, "2031-07-04.jsonl"), `${JSON.stringify(u2)}\n`);
    expect(readUnitQuoteDaysIndexed(["msg:whatsapp|m1"])).toEqual([
      "2031-07-01",
      "2031-07-04",
    ]);
    expect(readUnitQuoteDaysIndexed(["msg:whatsapp|m2"])).toEqual([
      "2031-07-04",
    ]);
    // request-vocabulary: rebuild the previous schema and reopen an unrelated projection.
    {
      using previous = new Database(INDEX);
      previous.run("pragma user_version = 5");
      previous.run("alter table owner_request_lines rename to decision_lines");
    }
    expect(readUnitQuoteDaysIndexed(["msg:whatsapp|m2"])).toStrictEqual([
      "2031-07-04",
    ]);
    {
      using rebuilt = new Database(INDEX, { readonly: true });
      expect(
        rebuilt
          .query(
            "select name from sqlite_master where name in ('decision_lines','owner_request_lines')"
          )
          .values()
      ).toStrictEqual([["owner_request_lines"]]);
    }
    // Corrupt index.sqlite (clearing WAL/SHM so SQLite reads the corrupted main file): next read rebuilds cleanly and drops stale unit-quotes.sqlite*.
    writeFileSync(staleQuotes, "stale");
    writeFileSync(`${staleQuotes}-wal`, "stale");
    writeFileSync(`${staleQuotes}-shm`, "stale");
    // A rebuild at a caller-supplied path must leave the default store and its siblings alone.
    const custom = mkdtempSync(join(tmpdir(), "life-custom-index-"));
    try {
      withMemoryStore((db) => db.run("select 1"), join(custom, "index.sqlite"));
    } finally {
      rmSync(custom, { force: true, recursive: true });
    }
    for (const suffix of ["", "-wal", "-shm"]) {
      expect(existsSync(`${staleQuotes}${suffix}`)).toBe(true);
    }
    rmSync(`${INDEX}-wal`, { force: true });
    rmSync(`${INDEX}-shm`, { force: true });
    writeFileSync(INDEX, "not-a-sqlite-file");
    expect(readUnitQuoteDaysIndexed(["msg:whatsapp|m1"])).toEqual([
      "2031-07-01",
      "2031-07-04",
    ]);
    expect(existsSync(staleQuotes)).toBe(false);
    expect(existsSync(`${staleQuotes}-wal`)).toBe(false);
    expect(existsSync(`${staleQuotes}-shm`)).toBe(false);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
    rmSync(staleQuotes, { force: true });
    rmSync(`${staleQuotes}-wal`, { force: true });
    rmSync(`${staleQuotes}-shm`, { force: true });
  }
});

test("h2-deleted-at-read and observations-by-ids-parity: narrow episode, observation, and ledger readers equal whole-log folds including multi-day id-closure and deletions", async () => {
  const u1 = unit({
    date: "2031-07-05",
    hash: "0000000000000001",
    id: "unit_000000000001",
    people: ["person:test-ana"],
  });
  const u2 = unit({
    date: "2031-07-08",
    hash: "0000000000000002",
    id: "unit_000000000002",
    people: ["person:test-ana"],
  });
  // Multi-day episode ep_1 spans day 05 and day 06 (tests id-closure!).
  const ep1a = makeEpisode({
    day: "2031-07-05",
    end: "2031-07-05 22:00",
    id: "ep_000000000001",
    start: "2031-07-05 18:00",
    units: [u1.id],
  });
  const ep1b = makeEpisode({
    day: "2031-07-06",
    end: "2031-07-06 11:00",
    id: "ep_000000000001",
    start: "2031-07-05 18:00",
    units: [u1.id, u2.id],
    what: "Dinner continued into brunch.",
  });
  const ep2 = makeEpisode({
    day: "2031-07-08",
    end: "2031-07-08 15:00",
    id: "ep_000000000002",
    start: "2031-07-08 14:00",
    title: "Deleted lunch",
    units: [u2.id],
  });
  const o1 = makeObs({
    date: "2031-07-05",
    id: "obs_000000000001",
    modality: "plan",
    unit: u1.id,
    when: "2031-07-12",
  });
  const o2 = makeObs({
    date: "2031-07-08",
    id: "obs_000000000002",
    madeBy: { ...madeBy, unitHash: u2.hash },
    text: "Secret fact to delete",
    unit: u2.id,
    when: "2031-07-12",
  });
  const o3 = makeObs({
    date: "2031-07-08",
    id: "obs_000000000003",
    madeBy: { ...madeBy, unitHash: u2.hash },
    text: "Outdated fact",
    unit: u2.id,
  });
  const delCorr: Correction = {
    at: "2031-07-09T00:00:00.000Z",
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs: [ep2.id, o2.id],
    said: "remove those",
    schemaVersion: 1,
    shown: [],
    withSources: false,
  };
  const outCorr: Correction = {
    at: "2031-07-09T01:00:00.000Z",
    kind: "outdated",
    note: "done",
    observations: [o3.id],
    schemaVersion: 1,
  };
  const l1 = makeLedger({
    at: "2031-07-05T10:00:00.000Z",
    id: "entry_000000000001",
    target: "rem:1",
  });
  const l2 = makeLedger({
    at: "2031-07-08T10:00:00.000Z",
    id: "entry_000000000002",
    kind: "ask",
    target: "ask:1",
  });

  try {
    mkdirSync(UNITS, { recursive: true });
    mkdirSync(EPISODES, { recursive: true });
    mkdirSync(OBSERVATIONS, { recursive: true });
    writeFileSync(join(UNITS, "2031-07-05.jsonl"), `${JSON.stringify(u1)}\n`);
    writeFileSync(join(UNITS, "2031-07-08.jsonl"), `${JSON.stringify(u2)}\n`);
    writeFileSync(
      join(EPISODES, "2031-07-05.jsonl"),
      `${JSON.stringify(ep1a)}\n`
    );
    writeFileSync(
      join(EPISODES, "2031-07-06.jsonl"),
      `${JSON.stringify(ep1b)}\n`
    );
    writeFileSync(
      join(EPISODES, "2031-07-08.jsonl"),
      `${JSON.stringify(ep2)}\n`
    );
    writeFileSync(
      join(OBSERVATIONS, "2031-07.jsonl"),
      `${JSON.stringify(o1)}\n${JSON.stringify(o2)}\n${JSON.stringify(o3)}\n`
    );
    writeFileSync(
      EXTRACTED,
      `${JSON.stringify({
        at: "2031-07-05T23:00:00.000Z",
        observations: 1,
        prompt: madeBy.prompt,
        run: madeBy.run,
        schemaVersion: 1,
        unit: u1.id,
        unitHash: u1.hash,
      })}\n${JSON.stringify({
        at: "2031-07-08T23:00:00.000Z",
        observations: 2,
        prompt: madeBy.prompt,
        run: madeBy.run,
        schemaVersion: 1,
        unit: u2.id,
        unitHash: u2.hash,
      })}\n`
    );
    writeFileSync(
      CORRECTIONS,
      `${JSON.stringify(delCorr)}\n${JSON.stringify(outCorr)}\n`
    );
    writeFileSync(LEDGER, `${JSON.stringify(l1)}\n${JSON.stringify(l2)}\n`);
    // o1 superseded by o3 (itself outdated by his word): the by-id read shows o1 retired as the whole fold does.
    writeFileSync(
      SUPERSESSIONS,
      `${JSON.stringify({
        at: "2031-07-08T23:30:00.000Z",
        by: o3.id,
        madeBy,
        observation: o1.id,
        schemaVersion: 1,
        validTo: "2031-07-08",
        why: "later news",
      })}\n`
    );

    const people = await readPeople();
    const wholeEps = episodesNow(
      (await readEpisodeFiles()).map((f) => f.line),
      people.corrections
    );
    const wholeObs = await observationsNow(people);
    const wholeLedger = await readLedger();

    // Episode readers: id-closure + deleted ep2 omitted
    expect(readEpisodesByIds([ep1a.id, ep2.id], people.corrections)).toEqual(
      wholeEps
    );
    expect(
      readEpisodesOverlapping(
        { from: "2031-07-06", to: "2031-07-06" },
        people.corrections
      )
    ).toEqual(wholeEps);
    expect(
      readRecentEpisodesForPeople([OWNER, "person:test-ana"], 30, people, 2)
    ).toEqual(wholeEps);

    // Observation readers: deleted o2 hidden, outdated o3 retired, exact parity with whole fold
    const ahead = await readObservationsAhead(peopleReadsOf(people), {
      fromDay: "2031-07-10",
      includeIds: [],
      undatedFromDay: "2031-06-10",
    });
    expect(
      observationsAheadOf(
        ahead.observations,
        ahead.statusInputs,
        "2031-07-10",
        new Set()
      )
    ).toEqual(
      observationsAheadOf(
        wholeObs.observations,
        wholeObs.statusInputs,
        "2031-07-10",
        new Set()
      )
    );
    const inRange = await readObservationsInRange(peopleReadsOf(people), {
      from: "2031-07-01",
      to: "2031-07-31",
    });
    expect(inRange.observations).toEqual(wholeObs.observations);
    const forDays = await readObservationsForDays(peopleReadsOf(people), {
      dates: ["2031-07-12"],
    });
    expect(forDays.observations.map((o) => o.id)).toEqual([o1.id]);
    const forExt = await readObservationsForExtract(peopleReadsOf(people), {
      priorFromDay: "2030-07-01",
      priorSubjects: ["person:test-ana"],
      recentFromDay: "2031-06-20",
      unitIds: [u1.id, u2.id],
    });
    expect(forExt.observations).toEqual(wholeObs.observations);

    // observations-by-ids-parity: a superseded (o1), a deleted (o2) and an outdated (o3) one, as the whole fold shows them.
    const byIds = await readObservationsByIds(
      [o1.id, o2.id, o3.id],
      peopleReadsOf(people)
    );
    expect(byIds.observations).toEqual(wholeObs.observations);
    expect(byIds.statusInputs.retired.get(o1.id)?.by).toBe(o3.id);
    expect(
      (await readObservationsByIds([o1.id], peopleReadsOf(people))).observations
    ).toEqual(wholeObs.observations.filter((o) => o.id === o1.id));

    // Thread steps need every sibling reading of the same source, including older readings of a different unit.
    expect(
      (await readStepObservations([o1.id], peopleReadsOf(people))).all.map(
        (o) => o.id
      )
    ).toStrictEqual([o1.id, o2.id, o3.id]);
    expect(
      (await readStepObservations([u1.id], peopleReadsOf(people))).observations
    ).toStrictEqual(wholeObs.observations);

    // Ledger readers
    expect(readLedgerNearDay("2031-07-05")).toEqual([l1]);
    expect(readLedgerForTodoPrefix("rem:")).toEqual([l1]);
    expect(readLedgerAskById(l2.id)).toEqual(l2);
    expect(wholeLedger).toEqual([l1, l2]);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(EPISODES, { force: true, recursive: true });
    rmSync(OBSERVATIONS, { force: true, recursive: true });
    rmSync(EXTRACTED, { force: true });
    rmSync(SUPERSESSIONS, { force: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(LEDGER, { force: true });
    rmSync(INDEX, { force: true });
  }
});

test("situations-hide-not-important-episodes: a not-important or wrong episode neither reaches a situation nor anchors its window", () => {
  const person = { ref: "person:test-bo", role: "with" as const };
  const older = makeEpisode({
    day: "2031-06-01",
    end: "2031-06-01 21:00",
    id: "ep_000000000011",
    people: [person],
    start: "2031-06-01 19:00",
  });
  const unimportant = makeEpisode({
    day: "2031-07-05",
    id: "ep_000000000012",
    people: [person],
  });
  const wrong = makeEpisode({
    day: "2031-07-06",
    end: "2031-07-06 21:00",
    id: "ep_000000000013",
    people: [person],
    start: "2031-07-06 19:00",
  });
  const said = (kind: "not-important" | "wrong", id: string) =>
    ({
      at: "2031-07-07T00:00:00.000Z",
      kind,
      observations: [id],
      schemaVersion: 1,
    }) as Correction;
  const people = {
    corrections: [
      said("not-important", unimportant.id),
      said("wrong", wrong.id),
    ],
    refOf: (ref: string) => ref,
  } as unknown as Parameters<typeof readRecentEpisodesForPeople>[2];
  try {
    mkdirSync(EPISODES, { recursive: true });
    for (const e of [older, unimportant, wrong]) {
      writeFileSync(join(EPISODES, `${e.day}.jsonl`), `${JSON.stringify(e)}\n`);
    }
    expect(
      readRecentEpisodesForPeople(["person:test-bo"], 10, people).map(
        (e) => e.id
      )
    ).toEqual([older.id]);
  } finally {
    rmSync(EPISODES, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("whole-set seq > lastSeq folds (readAll & readLedger) parse only the appended row", async () => {
  try {
    rmSync(OWNER_REQUESTS, { force: true });
    rmSync(LEDGER, { force: true });
    rmSync(INDEX, { force: true });

    const l1 = makeLedger({ id: "entry_0000000000a1" });
    const l2 = makeLedger({ id: "entry_0000000000a2" });
    const l3 = makeLedger({ id: "entry_0000000000a3" });
    mkdirSync(dirname(LEDGER), { recursive: true });
    writeFileSync(LEDGER, `${JSON.stringify(l1)}\n${JSON.stringify(l2)}\n`);
    expect((await readLedger()).length).toBe(2);

    const parseSpy = spyOn(JSON, "parse");
    appendFileSync(LEDGER, `${JSON.stringify(l3)}\n`);
    parseSpy.mockClear();
    const afterLedger = await readLedger();
    expect(afterLedger.length).toBe(3);
    // 1 parse in readLogSince + 1 parse in readLedgerIncremental for the single appended row (never all 3!).
    expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(2);
    parseSpy.mockRestore();

    // Same for readAll() over requests-for-owner.jsonl
    const baseAsk = {
      context: "ctx",
      deadline: new Date(NOW.getTime() + 2 * DAY).toISOString(),
      links: [],
      onSilence: "yes" as const,
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: "Proceed?",
      title: "T",
    };
    await submitOwnerRequest("planner", { ...baseAsk, title: "A" }, NOW);
    await submitOwnerRequest("planner", { ...baseAsk, title: "B" }, NOW);
    expect(readAll().size).toBe(2);

    await submitOwnerRequest("planner", { ...baseAsk, title: "C" }, NOW);
    const decSpy = spyOn(JSON, "parse");
    const cards = readAll();
    expect(cards.size).toBe(3);
    // Only the 1 newly appended line is parsed from disk + SQLite (never all 3).
    expect(decSpy.mock.calls.length).toBeLessThanOrEqual(2);
    decSpy.mockRestore();
  } finally {
    rmSync(OWNER_REQUESTS, { force: true });
    rmSync(LEDGER, { force: true });
    rmSync(INDEX, { force: true });
  }
});

test("request cross-card parity: lapsed, waiting behind same chat, merged, send-ahead, and deleted match agentQuestionsNow", async () => {
  const askDraft = (text: string) => ({
    channel: "whatsapp" as const,
    styleDigest: "none",
    text,
    to: "Test Ana",
  });
  const chatDraft = (text: string) => ({
    ...askDraft(text),
    chat: "33600000099@s.whatsapp.net",
  });
  const makeAsk = (over: Record<string, unknown> = {}) => ({
    context: "Context for the request.",
    deadline: new Date(NOW.getTime() + 2 * DAY).toISOString(),
    links: [],
    onSilence: "skip" as const,
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "skip", label: "Skip" },
    ],
    question: "Send this message?",
    title: "Send reply",
    ...over,
  });
  try {
    rmSync(OWNER_REQUESTS, { force: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(INDEX, { force: true });

    // 1. Lapsed card (past deadline and superseded by a newer card in the same chat by the same asker)
    const chat3Draft = (text: string) => ({
      ...askDraft(text),
      chat: "33600000097@s.whatsapp.net",
    });
    const lapsed = await submitOwnerRequest(
      "planner",
      makeAsk({
        deadline: new Date(NOW.getTime() + HOUR).toISOString(),
        draft: askDraft("Old draft"),
        title: "Lapsed card",
      }),
      NOW,
      () => Promise.resolve(chat3Draft("Old draft"))
    );
    const superseding = await submitOwnerRequest(
      "planner",
      makeAsk({
        deadline: new Date(NOW.getTime() + 4 * DAY).toISOString(),
        draft: askDraft("Newer draft"),
        title: "Newer card on same chat",
      }),
      new Date(NOW.getTime() + HOUR + 1000),
      () => Promise.resolve(chat3Draft("Newer draft"))
    );

    // 2. First draft card in chat (ahead) + second draft card in same chat (waiting behind it) + merged card
    const ahead = await submitOwnerRequest(
      "planner",
      makeAsk({ draft: askDraft("First message"), title: "First in chat" }),
      NOW,
      () => Promise.resolve(chatDraft("First message"))
    );
    const waiting = await submitOwnerRequest(
      "helper",
      makeAsk({ draft: askDraft("Second message"), title: "Waiting in chat" }),
      new Date(NOW.getTime() + 1000),
      () => Promise.resolve(chatDraft("Second message"))
    );
    const merged = await submitOwnerRequest(
      "planner",
      makeAsk({
        draft: askDraft("Combined message"),
        merges: waiting.id,
        title: "Merged in chat",
      }),
      new Date(NOW.getTime() + 2000),
      () => Promise.resolve(chatDraft("Combined message"))
    );

    // 3. Card with an explicit subject (`area:work`) for ref-based lookup
    const target = await submitOwnerRequest(
      "planner",
      makeAsk({
        onSilence: "ok",
        options: [
          { id: "ok", label: "OK" },
          { id: "no", label: "No" },
        ],
        subject: "area:work",
        title: "Subject card",
      }),
      new Date(NOW.getTime() + 3000)
    );

    // 4. Send-ahead card in a second chat: answered first draft (sending) + waiting second draft
    const chat2Draft = (text: string) => ({
      ...askDraft(text),
      chat: "33600000098@s.whatsapp.net",
    });
    const sendAhead = await submitOwnerRequest(
      "planner",
      makeAsk({ draft: askDraft("Send ahead"), title: "Send ahead" }),
      new Date(NOW.getTime() + 3200),
      () => Promise.resolve(chat2Draft("Send ahead"))
    );
    const behindSend = await submitOwnerRequest(
      "helper",
      makeAsk({ draft: askDraft("Behind send"), title: "Behind send" }),
      new Date(NOW.getTime() + 3400),
      () => Promise.resolve(chat2Draft("Behind send"))
    );
    appendFileSync(
      OWNER_REQUESTS,
      `${JSON.stringify({
        at: new Date(NOW.getTime() + 3600).toISOString(),
        id: sendAhead.id,
        kind: "answered",
        options: ["send"],
        schemaVersion: 3,
        via: "session",
      })}\n`
    );

    // 5. Card withdrawn by deletion (`withdrawRequestsForDeletedSources`)
    const doomed = await submitOwnerRequest(
      "planner",
      makeAsk({
        onSilence: "ok",
        options: [
          { id: "ok", label: "OK" },
          { id: "no", label: "No" },
        ],
        title: "Deleted card",
      }),
      new Date(NOW.getTime() + 4000)
    );
    await withdrawRequestsForDeletedSources(
      [doomed.id],
      new Date(NOW.getTime() + 5000)
    );

    // Check early (while `behindSend` is still waiting behind `sendAhead`'s in-flight send) AND late (after `lapsed` lapses).
    const checkEarly = new Date(NOW.getTime() + 4000);
    const earlyWhole = agentQuestionsNow(checkEarly, {
      includeOwnerComposedMessages: true,
    });
    expect(earlyWhole.find((d) => d.id === behindSend.id)?.state).toBe(
      "waiting"
    );
    expect(
      readSubmittedRequestById(behindSend.id, checkEarly, {
        includeOwnerComposedMessages: true,
      })
    ).toEqual(earlyWhole.find((d) => d.id === behindSend.id));
    expect(
      readOpenSubmittedRequests(checkEarly, {
        includeOwnerComposedMessages: true,
      })
    ).toEqual(earlyWhole.filter((d) => d.state === "open"));

    const checkAt = new Date(NOW.getTime() + 2 * HOUR);
    const whole = agentQuestionsNow(checkAt, {
      includeOwnerComposedMessages: true,
    });

    // Sanity check that each cross-card state is actually exercised in this fixture!
    expect(whole.find((d) => d.id === lapsed.id)?.state).toBe("lapsed");
    expect(whole.find((d) => d.id === waiting.id)?.state).toBe("withdrawn");
    expect(whole.find((d) => d.id === doomed.id)?.state).toBe("withdrawn");

    // Every single id matches agentQuestionsNow exactly (including state, waitingBehind, withdrawn, deleted).
    for (const id of [
      lapsed.id,
      superseding.id,
      ahead.id,
      waiting.id,
      target.id,
      merged.id,
      sendAhead.id,
      behindSend.id,
      doomed.id,
    ]) {
      expect(
        readSubmittedRequestById(id, checkAt, {
          includeOwnerComposedMessages: true,
        })
      ).toEqual(whole.find((d) => d.id === id));
    }

    // Open set matches agentQuestionsNow filtered to state === "open".
    expect(
      readOpenSubmittedRequests(checkAt, {
        includeOwnerComposedMessages: true,
      })
    ).toEqual(whole.filter((d) => d.state === "open"));

    // Ref lookup matches agentQuestionsNow filtered to cards citing that ref or subject.
    const byRef = readSubmittedRequestsForRefs(["area:work"], checkAt, {
      includeOwnerComposedMessages: true,
    });
    expect(byRef).toEqual(whole.filter((d) => d.subject === "area:work"));
  } finally {
    rmSync(OWNER_REQUESTS, { force: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(INDEX, { force: true });
  }
});

test("observations-sync-one-transaction: a bad extracted.jsonl line leaves the observations cursor where it was", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-obs-sync-"));
  const paths = {
    extracted: join(dir, "extracted.jsonl"),
    observationsDir: join(dir, "observations"),
    supersessions: join(dir, "supersessions.jsonl"),
  };
  mkdirSync(paths.observationsDir);
  writeFileSync(
    join(paths.observationsDir, "2031-07.jsonl"),
    `${JSON.stringify(makeObs())}\n`
  );
  writeFileSync(paths.extracted, "not json\n");
  const cursors = () =>
    withMemoryStore(
      (db) =>
        db
          .query<{ n: number }, []>(
            "select count(*) as n from projection_cursors"
          )
          .get()?.n,
      join(dir, "index.sqlite")
    );
  expect(() =>
    withMemoryStore(
      (db) => syncObservationsInDb(db, paths),
      join(dir, "index.sqlite")
    )
  ).toThrow();
  expect(cursors()).toBe(0);
  rmSync(dir, { force: true, recursive: true });
});

test("unit sync diffs rewritten day files", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-units-diff-"));
  const unitsDir = join(dir, "units");
  const idx = join(dir, "index.sqlite");
  mkdirSync(unitsDir);
  const day1 = "2031-08-10";
  const day2 = "2031-08-11";
  const f1 = join(unitsDir, `${day1}.jsonl`);
  const f2 = join(unitsDir, `${day2}.jsonl`);
  const u1 = unit({
    date: day1,
    hash: "0000000000000001",
    id: "unit_000000000001",
    people: ["person:owner", "person:test-ana"],
    quotes: ["m1"],
  });
  const u2 = unit({
    date: day1,
    hash: "0000000000000002",
    id: "unit_000000000002",
    people: ["person:owner"],
  });
  const u3 = unit({
    date: day1,
    hash: "0000000000000003",
    id: "unit_000000000003",
    people: ["person:owner"],
  });
  const u4 = unit({
    date: day2,
    hash: "0000000000000004",
    id: "unit_000000000004",
    people: ["person:owner", "person:test-ana"],
  });
  const atomicWrite = (path: string, list: (typeof u1)[]) => {
    writeFileSync(
      `${path}.tmp`,
      `${list.map((u) => JSON.stringify(u)).join("\n")}\n`
    );
    renameSync(`${path}.tmp`, path);
  };
  try {
    atomicWrite(f1, [u1, u2, u3]);
    atomicWrite(f2, [u4]);
    withMemoryStore((db) => {
      syncUnitsInDb(db, unitsDir);
      db.run("delete from index_dirty");

      // Atomic rewrite of day1: only u1 changes (drops person:test-ana & quote m1), u3 removed, u2 untouched.
      const u1Updated = unit({
        date: day1,
        hash: "0000000000000011",
        id: u1.id,
        people: ["person:owner"],
        quotes: ["m2"],
      });
      atomicWrite(f1, [u1Updated, u2]);
      syncUnitsInDb(db, unitsDir);
      const dirty = db
        .query<{ id: string }, []>("select id from index_dirty order by id")
        .all()
        .map((r) => r.id);
      expect(dirty).toEqual([u1.id, u3.id]);
      expect(
        db
          .query<{ person: string }, [string]>(
            "select person from unit_people_raw where unit = ? order by person"
          )
          .all(u1.id)
          .map((r) => r.person)
      ).toEqual(["person:owner"]);
      expect(
        db
          .query<{ ref: string }, [string]>(
            "select ref from unit_quotes where unit = ? order by ref"
          )
          .all(u1.id)
          .map((r) => r.ref)
      ).toEqual(["msg:voice|m2"]);
      expect(
        db
          .query<{ id: string }, [string]>(
            "select id from unit_lines where id = ?"
          )
          .get(u3.id)
      ).toBeNull();
      db.run("delete from index_dirty");

      // Move u4 from day2 to day1 (day1 processed before day2): u4 must survive on day1 with updated date.
      const u4Moved = { ...u4, date: day1, hash: "0000000000000014" };
      atomicWrite(f1, [u1Updated, u2, u4Moved]);
      atomicWrite(f2, []);
      syncUnitsInDb(db, unitsDir);
      const movedDirty = db
        .query<{ id: string }, []>("select id from index_dirty order by id")
        .all()
        .map((r) => r.id);
      expect(movedDirty).toEqual([u4.id]);
      expect(
        db
          .query<{ date: string }, [string]>(
            "select date from unit_lines where id = ?"
          )
          .get(u4.id)?.date
      ).toBe(day1);
    }, idx);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
