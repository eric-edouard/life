import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { Correction } from "../../records/correction";
import { Episode } from "../../records/episode";
import { Extracted } from "../../records/extracted";
import { LedgerEntry } from "../../records/ledger-entry";
import { Observation } from "../../records/observation";
import { Supersession } from "../../records/supersession";
import { Unit } from "../../records/unit";
import { action, madeBy, unit } from "../../test-data/record-fixtures";
import { OWNER } from "../identity/read-truth";
import { readLedger } from "../ledger/read-ledger";
import { oneMatter } from "../needs-owner/matter-list";
import { readPeople } from "../people/read-people";
import {
  CORRECTIONS,
  EPISODES,
  EXTRACTED,
  INDEX,
  LEDGER,
  MATTER_LOG,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNITS,
} from "../store/memory-paths";
import { appendMatterEvent } from "./matter-writer";
import {
  liveMatterBook,
  readMatterBook,
  readMatterBookAndRecords,
  readMatterRecords,
  readThreadBook,
} from "./matters";

// Regression case: matters-indexed-book-parity (#3005)

const TODAY = "2031-08-10";
const DAY_ONE = "2031-08-01";
const DAY_TWO = "2031-08-02";
const MONTH = "2031-08";
const HASH_LEN = 16;
const HEX_SUFFIX_LEN = 12;
const HIGH_CONFIDENCE = 0.9;
const NONE: null = Object.getPrototypeOf(Object.prototype);
const hashOfUnit = (id: string): string =>
  id.slice(-HEX_SUFFIX_LEN).padStart(HASH_LEN, "0");

const makeUnit = (id: string, day = DAY_ONE): Unit =>
  unit({
    date: day,
    end: `${day}T10:00:00.000Z`,
    hash: hashOfUnit(id),
    id,
    key: `conv-${id}`,
    refs: [`conv-${id}#0-1`],
    start: `${day}T09:00:00.000Z`,
    title: `Synthetic unit ${id}`,
  });

const makeObs = (
  over: Partial<Observation> & { sourceRef?: string } = {}
): Observation => {
  const { sourceRef, ...rest } = over;
  const unitId = rest.unit ?? "unit_000000000001";
  return Observation.parse({
    about: "person:test-nina",
    area: NONE,
    at: `${DAY_ONE}T09:15:00.000Z`,
    confidence: HIGH_CONFIDENCE,
    date: DAY_ONE,
    id: "obs_000000000001",
    importance: 3,
    madeBy: { ...madeBy, unitHash: hashOfUnit(unitId) },
    modality: "fact",
    quote: "Synthetic quote",
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: sourceRef ?? "msg:whatsapp|src-1" },
    speaker: OWNER,
    subjects: [OWNER, "person:test-nina"],
    text: "Synthetic task",
    type: "to_do",
    tz: "Asia/Bangkok",
    unit: unitId,
    validFrom: rest.date ?? DAY_ONE,
    validTo: NONE,
    when: "2031-08-15",
    ...rest,
  });
};

const makeFact = (
  id: string,
  unitId: string,
  over: Partial<Observation> = {}
): Observation =>
  makeObs({
    at: `${DAY_TWO}T11:30:00.000Z`,
    date: DAY_TWO,
    id,
    sourceRef: `msg:whatsapp|${id}`,
    type: "news",
    unit: unitId,
    when: NONE,
    ...over,
  });

const makeEp = (over: Partial<Episode> = {}): Episode =>
  Episode.parse({
    copies: [],
    day: DAY_ONE,
    end: `${DAY_ONE} 10:00`,
    id: "ep_000000000001",
    importance: 2,
    madeBy,
    people: [{ ref: "person:test-nina", role: "with" }],
    place: NONE,
    schemaVersion: 1,
    start: `${DAY_ONE} 09:00`,
    title: "Vendor follow-up",
    units: ["unit_000000000001"],
    what: "Discussed vendor invoice.",
    within: NONE,
    ...over,
  });

const clearMemory = async (): Promise<void> => {
  await Promise.all([
    rm(CORRECTIONS, { force: true }),
    rm(EPISODES, { force: true, recursive: true }),
    rm(EXTRACTED, { force: true }),
    rm(INDEX, { force: true }),
    rm(`${INDEX}-wal`, { force: true }),
    rm(`${INDEX}-shm`, { force: true }),
    rm(LEDGER, { force: true }),
    rm(MATTER_LOG, { force: true }),
    rm(OBSERVATIONS, { force: true, recursive: true }),
    rm(SUPERSESSIONS, { force: true }),
    rm(UNITS, { force: true, recursive: true }),
  ]);
};

const seedUnitsAndEpisodes = (): void => {
  const units = [
    makeUnit("unit_000000000001"),
    makeUnit("unit_000000000002"),
    makeUnit("unit_000000000003"),
    makeUnit("unit_000000000004"),
    makeUnit("unit_000000000005"),
    makeUnit("unit_000000000006"),
  ];
  appendJsonl(join(UNITS, `${DAY_ONE}.jsonl`), Unit, units);
  appendJsonl(join(EPISODES, `${DAY_ONE}.jsonl`), Episode, [
    makeEp({ id: "ep_000000000001", units: ["unit_000000000001"] }),
    makeEp({
      day: DAY_TWO,
      end: `${DAY_TWO} 10:00`,
      id: "ep_000000000002",
      start: `${DAY_TWO} 09:00`,
      title: "Wrong episode",
      units: ["unit_000000000001"],
    }),
  ]);
  const extracted = [
    {
      at: `${DAY_ONE}T09:05:00.000Z`,
      observations: 1,
      prompt: "p-old",
      run: "r0",
      unit: "unit_000000000003",
      unitHash: hashOfUnit("unit_000000000003"),
    },
    {
      at: `${DAY_ONE}T09:05:00.000Z`,
      observations: 1,
      prompt: "p-old",
      run: "r0",
      unit: "unit_000000000005",
      unitHash: hashOfUnit("unit_000000000005"),
    },
    ...units.map((u) => ({
      at: `${DAY_ONE}T09:10:00.000Z`,
      observations: 1,
      prompt: "p",
      run: "r1",
      unit: u.id,
      unitHash: u.hash,
    })),
  ].map((e) => Extracted.parse({ ...e, schemaVersion: 1 }));
  appendJsonl(EXTRACTED, Extracted, extracted);
};

const staleMadeByFor = (unitId: string): Observation["madeBy"] => ({
  ...madeBy,
  prompt: "p-old",
  run: "r0",
  unitHash: hashOfUnit(unitId),
});

const seedPrimaryObservations = (path: string): void => {
  appendJsonl(path, Observation, [
    makeObs({
      id: "obs_000000000001",
      sourceRef: "msg:whatsapp|m1",
      text: "Send wire to studio",
    }),
    makeObs({
      id: "obs_000000000002",
      sourceRef: "msg:whatsapp|m2",
      speaker: "agent:nightly-helper",
      text: "Agent note",
    }),
    makeObs({
      id: "obs_000000000003",
      sourceRef: "msg:whatsapp|m3",
      text: "Deleted studio task",
    }),
    makeObs({
      id: "obs_000000000010",
      sourceRef: "msg:whatsapp|m10",
      text: "Book plumber",
      unit: "unit_000000000002",
    }),
    makeFact("obs_000000000011", "unit_000000000003", {
      at: `${DAY_TWO}T08:00:00.000Z`,
      madeBy: staleMadeByFor("unit_000000000003"),
      text: "Stale reading",
    }),
    makeFact("obs_000000000012", "unit_000000000003", {
      at: `${DAY_TWO}T11:30:00.000Z`,
      text: "Plumber finished",
    }),
    makeFact("obs_000000000013", "unit_000000000003", {
      at: `${DAY_TWO}T14:00:00.000Z`,
      text: "Plumber receipt arrived",
    }),
  ]);
};

const seedObservations = (): void => {
  const path = join(OBSERVATIONS, `${MONTH}.jsonl`);
  seedPrimaryObservations(path);
  appendJsonl(path, Observation, [
    makeObs({
      id: "obs_000000000020",
      sourceRef: "msg:whatsapp|m20",
      text: "Renew parking pass",
      unit: "unit_000000000004",
    }),
    makeFact("obs_000000000021", "unit_000000000004", {
      at: `${DAY_TWO}T16:45:00.000Z`,
      text: "Wrong parking note",
    }),
    makeObs({
      id: "obs_000000000030",
      madeBy: staleMadeByFor("unit_000000000005"),
      sourceRef: "msg:whatsapp|m30",
      text: "Sign lease addendum",
      unit: "unit_000000000005",
    }),
    makeObs({
      id: "obs_000000000031",
      sourceRef: "msg:whatsapp|m30",
      text: "Sign lease addendum",
      unit: "unit_000000000005",
    }),
    makeObs({
      id: "obs_000000000099",
      sourceRef: "msg:whatsapp|m99",
      text: "Buy coffee beans",
      unit: "unit_000000000006",
    }),
  ]);
};

const seedCorrections = (): void => {
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: `${DAY_TWO}T18:00:00.000Z`,
      kind: "wrong",
      note: "Wrong parking note and episode",
      observations: ["obs_000000000021", "ep_000000000002"],
      schemaVersion: 1,
    },
    {
      at: `${DAY_TWO}T18:02:00.000Z`,
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["obs_000000000003"],
      said: "remove synthetic task",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
    {
      at: `${DAY_TWO}T18:05:00.000Z`,
      kind: "outdated",
      note: "Already signed",
      observations: ["obs_000000000030"],
      schemaVersion: 1,
    },
    {
      at: `${DAY_TWO}T18:10:00.000Z`,
      kind: "matter-reopened",
      note: "Still waiting",
      schemaVersion: 1,
      steps: ["obs_000000000031"],
    },
  ]);
};

const seedSupersessionsAndCorrections = (): void => {
  appendJsonl(SUPERSESSIONS, Supersession, [
    {
      at: `${DAY_TWO}T08:05:00.000Z`,
      by: "obs_000000000011",
      madeBy,
      observation: "obs_000000000010",
      schemaVersion: 1,
      validTo: DAY_TWO,
      why: "Stale replacement",
    },
    {
      at: `${DAY_TWO}T12:00:00.000Z`,
      by: "obs_000000000012",
      madeBy,
      observation: "obs_000000000010",
      schemaVersion: 1,
      validTo: DAY_TWO,
      why: "Plumber done",
    },
    {
      at: `${DAY_TWO}T15:00:00.000Z`,
      by: "obs_000000000013",
      madeBy,
      observation: "obs_000000000010",
      schemaVersion: 1,
      validTo: DAY_TWO,
      why: "Later note",
    },
    {
      at: `${DAY_TWO}T17:00:00.000Z`,
      by: "obs_000000000021",
      madeBy,
      observation: "obs_000000000020",
      schemaVersion: 1,
      validTo: DAY_TWO,
      why: "Hidden replacement",
    },
  ]);
  seedCorrections();
};
const seedLedger = (): void => {
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Work", title: "Send wire to studio" },
      at: `${DAY_ONE}T10:30:00.000Z`,
      id: "entry_000000000001",
      instruction: {
        at: `${DAY_ONE}T09:15:00.000Z`,
        quote: "Send wire to studio",
        ref: "obs_000000000001",
      },
      target: "reminder:101",
    }),
  ]);
};

const seedAllFixtures = (): string[] => {
  seedUnitsAndEpisodes();
  seedObservations();
  seedSupersessionsAndCorrections();
  seedLedger();
  return seedMatters();
};

const seedMatters = (): string[] => {
  const seeds = [
    {
      id: "matter_00000000a001",
      key: "m:unit",
      ref: "unit_000000000001",
      title: "Studio wire",
    },
    {
      id: "matter_00000000a002",
      key: "m:sup",
      ref: "obs_000000000010",
      title: "Plumber",
    },
    {
      id: "matter_00000000a003",
      key: "m:hid",
      ref: "obs_000000000020",
      title: "Parking pass",
    },
    {
      id: "matter_00000000a004",
      key: "m:suc",
      ref: "obs_000000000030",
      title: "Lease addendum",
    },
  ];
  for (const s of seeds) {
    const src = {
      at: `${DAY_ONE}T09:15:00.000Z`,
      channel: "whatsapp",
      quote: s.title,
      ref: s.ref,
    };
    appendMatterEvent({
      at: `${DAY_ONE}T10:00:00.000Z`,
      by: "owner",
      delivery: "offer",
      evidence: "strong",
      goal: s.title,
      impact: "medium",
      kind: "opened",
      matterId: s.id,
      matterKey: s.key,
      origin: "ask",
      people: ["person:test-nina"],
      primary: src,
      projects: [],
    });
    appendMatterEvent({
      at: `${DAY_ONE}T10:01:00.000Z`,
      by: "owner",
      kind: "step",
      matterId: s.id,
      owes: "owner",
      refs: [src],
      stepKind: "to_do",
      text: s.title,
    });
  }
  return seeds.map((s) => s.id);
};

const paritySnapshotOf = (
  indexedBook: Awaited<ReturnType<typeof readMatterBook>>,
  full: Awaited<ReturnType<typeof readMatterBookAndRecords>>,
  threadBooks: readonly { full: unknown; thread: unknown }[]
): Record<string, unknown> => {
  const byId = new Map(indexedBook.map((m) => [m.id, m]));
  const studio = byId.get("matter_00000000a001");
  const studioRefs = studio?.steps.map((s) => s.ref) ?? [];
  const agentEnding = studio?.steps.find(
    (s) => s.ref === "obs_000000000002"
  )?.ending;
  return {
    agentReportEndingWhy:
      agentEnding?.by === "record" ? agentEnding.why : undefined,
    bookMatchesFull: indexedBook,
    bookMatchesLive: indexedBook,
    hasDeletedObs: studioRefs.includes("obs_000000000003"),
    hasLiveEp: studioRefs.includes("ep_000000000001"),
    hasUncitedOwnerStep: full.ownerSteps.some(
      (s) => s.id === "obs_000000000099"
    ),
    hasWrongEp: studioRefs.includes("ep_000000000002"),
    parkingEndingAt: byId
      .get("matter_00000000a003")
      ?.steps.find((s) => s.ref === "obs_000000000020")?.ending?.at,
    plumberEndingAt: byId
      .get("matter_00000000a002")
      ?.steps.find((s) => s.ref === "obs_000000000010")?.ending?.at,
    plumberStepRefs: byId.get("matter_00000000a002")?.steps.map((s) => s.ref),
    threadBooksMatch: threadBooks.every(
      (t) => JSON.stringify(t.thread) === JSON.stringify(t.full)
    ),
  };
};

describe("matters-indexed-book-parity", () => {
  it("matches full readMatterRecords projection and thread reads across supersession, hidden replacements, succession, corrections and preserves uncited ownerSteps", async () => {
    await clearMemory();
    expect(await readMatterBook(await readPeople(), TODAY)).toStrictEqual([]);
    const matterIds = seedAllFixtures();
    const people = await readPeople();
    const [indexedBook, full, records] = await Promise.all([
      readMatterBook(people, TODAY),
      readMatterBookAndRecords(people, TODAY),
      readMatterRecords(people),
    ]);
    const threadBooks = await Promise.all(
      matterIds.map(async (id) => ({
        full: full.book.filter((m) => m.id === id),
        thread: (await readThreadBook(id, people, TODAY))?.book,
      }))
    );
    expect(paritySnapshotOf(indexedBook, full, threadBooks)).toStrictEqual({
      agentReportEndingWhy: "His agents' report: never a step he owes.",
      bookMatchesFull: full.book,
      bookMatchesLive: liveMatterBook(records, TODAY),
      hasDeletedObs: false,
      hasLiveEp: true,
      hasUncitedOwnerStep: true,
      hasWrongEp: false,
      parkingEndingAt: `${DAY_TWO}T17:00:00.000Z`,
      plumberEndingAt: `${DAY_TWO}T11:30:00.000Z`,
      plumberStepRefs: ["obs_000000000010"],
      threadBooksMatch: true,
    });
  });

  it("one-matter-scoped-parity: a matter read over its own lines is the one read over the whole book, by its id, a step's or a linked instruction's", async () => {
    const people = await readPeople();
    const whole = await readMatterBook(people, TODAY);
    const instructions = readLedger().flatMap((l) =>
      typeof l.instruction?.ref === "string" && l.instruction.ref !== ""
        ? [l.id, l.instruction.ref]
        : []
    );
    const ids = new Set([
      ...whole.flatMap((m) => [m.id, ...m.steps.map((s) => s.ref)]),
      ...instructions,
      "matter_00000000ffff",
      "obs_00000000ffff",
    ]);
    const reads = await Promise.all(
      [...ids].map(async (id) => {
        const found = await readThreadBook(id, people, TODAY);
        return {
          id,
          scoped:
            found && (await oneMatter([id], { book: found.book, people })),
          whole: await oneMatter([id], { book: whole, people }),
        };
      })
    );
    expect(reads.filter((r) => r.whole).length).toBeGreaterThan(whole.length);
    for (const r of reads) {
      expect(r.scoped, r.id).toStrictEqual(r.whole);
    }
  });
});
