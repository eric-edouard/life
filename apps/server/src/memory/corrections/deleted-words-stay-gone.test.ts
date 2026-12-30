import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { Correction } from "../../records/correction";
import type { Observation } from "../../records/observation";
import { parseOwnerText } from "../../records/owner-text";
import type { Unit } from "../../records/unit";
import { Unresolved } from "../../records/unresolved";
import { Verdict } from "../../records/verdict";
import { inputs } from "../../test-data/owner-requests-test-inputs";
import { unit as unitFixture } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceStore,
} from "../../test-data/store-fixtures";
import { apply } from "../../voice-server/voice-server-feed";
import * as voiceStores from "../../voice-server/voice-store";
import type { Truth } from "../identity/read-truth";
import { hydrateObservationsInDb } from "../index/memory-reads";
import { openMemoryStore } from "../index/memory-store";
import { requestsForOwnerOf } from "../needs-owner/owner-request-model";
import { MentionsFile, readMentions, readMentionsOn } from "../people/mentions";
import { readUnresolvedPeople } from "../people/read-people";
import { topicsOf } from "../reads/read-area-page";
import * as appendedReads from "../store/appended-reads";
import {
  CORRECTIONS,
  EXTRACTED,
  INDEX,
  MENTIONS,
  mentionsPath,
  UNITS,
  UNRESOLVED,
  VERDICTS,
} from "../store/memory-paths";
import * as buildUnits from "../units/build-units";
import * as unitReads from "../units/read-units";
import { TOLD_LIFE, ToldLife } from "../units/told-life";
import {
  deletedQuotesOf,
  quoteKeyOf,
  readReachedUnits,
} from "../units/unit-lines";
import {
  readVerdicts,
  readVerdictsRaw,
  verdictOf,
} from "../units/unit-verdicts";
import * as unitWords from "../units/unit-words";
import {
  cutOf,
  deletionsOf,
  messageRefOf,
  NO_DELETIONS,
  whyNow,
} from "./deletions";

const M1_AT = "2026-10-14T10:00:00.000Z";
const M2_AT = "2026-10-14T10:05:00.000Z";
const M1_TEXT = "Meet Sam the lantern maker at dawn";
const M2_TEXT = "Bring the spare blue toolbox tomorrow";
const M1_REF = messageRefOf("told-life", `told-life:${M1_AT}`);
const M2_REF = messageRefOf("told-life", `told-life:${M2_AT}`);

const madeBy = { prompt: "episodes/v9", run: "run_20261014_000000" };

const toldUnit: Unit = {
  date: "2026-10-14",
  end: M2_AT,
  hash: "0123456789abcdef",
  id: "unit_00000000a01d",
  key: "told-life",
  people: ["person:owner"],
  refs: [M1_REF, M2_REF],
  schemaVersion: 1,
  source: "told-life",
  start: M1_AT,
  stats: { chars: M1_TEXT.length + M2_TEXT.length, fromMe: 2, items: 2 },
  title: "Told Life",
};

const cleanupFiles = [
  CORRECTIONS,
  INDEX,
  TOLD_LIFE,
  UNRESOLVED,
  VERDICTS,
  join(UNITS, "2026-10-14.jsonl"),
  mentionsPath("2026-10"),
];

const wipe = () => {
  for (const f of cleanupFiles) {
    rmSync(f, { force: true });
  }
  rmSync(MENTIONS, { force: true, recursive: true });
};

const seedToldLifeUnit = () => {
  mkdirSync(UNITS, { recursive: true });
  writeFileSync(
    join(UNITS, "2026-10-14.jsonl"),
    `${JSON.stringify(toldUnit)}\n`
  );
  appendJsonl(TOLD_LIFE, ToldLife, [
    { at: M1_AT, said: M1_TEXT, schemaVersion: 1 },
    { at: M2_AT, said: M2_TEXT, schemaVersion: 1 },
  ]);
  const { db } = openMemoryStore(INDEX);
  try {
    db.run(
      "insert or replace into units values (?, ?, ?, ?, 3, 'news', null, '', 2, ?)",
      [
        toldUnit.id,
        toldUnit.date,
        toldUnit.source,
        toldUnit.title,
        toldUnit.key,
      ]
    );
  } finally {
    db.close();
  }
};

const writeDeletion = (
  over: Partial<Extract<Correction, { kind: "deleted" }>>
) => {
  const c = delCorrection(over);
  appendJsonl(CORRECTIONS, Correction, [c]);
  return deletionsOf([c]);
};

const delCorrection = (
  over: Partial<Extract<Correction, { kind: "deleted" }>>
): Correction => ({
  at: "2026-10-16T11:00:00.000Z",
  cuts: [],
  kind: "deleted",
  oldHashes: [],
  refs: [],
  said: "synthetic delete",
  schemaVersion: 1,
  shown: [],
  withSources: false,
  ...over,
});

const emptyTruth: Truth = {
  areas: [],
  chats: [],
  me: parseOwnerText(""),
  organizations: [],
  people: [],
  projects: [],
};

const guessInputs = (
  evidence: { quote: string; unit: string }[],
  over: Partial<Parameters<typeof inputs>[1]> = {},
  deletedEvidence?: ReadonlySet<string>
) => {
  const base = inputs([], { inferred: ["inf_sam"], ...over });
  return {
    ...base,
    deletedEvidence,
    people: {
      ...base.people,
      inferred: base.people.inferred.map((p) => ({
        ...p,
        evidence,
        name: "Sam lantern maker",
        relation: "the lantern maker",
      })),
    },
    where: new Map([
      [
        toldUnit.id,
        { at: toldUnit.date, channel: "Told Life", isHeard: false },
      ],
    ]),
  };
};

afterEach(wipe);

// --- Item 1: people-inferred.jsonl evidence quotes & card hiding ---

test("item 1: untouched guess keeps its quote and card", async () => {
  seedToldLifeUnit();
  const evidence = [{ quote: M1_TEXT, unit: toldUnit.id }];
  const deletedEvidence = await deletedQuotesOf(
    evidence,
    () => null,
    emptyTruth,
    NO_DELETIONS
  );
  expect(deletedEvidence.size).toBe(0);
  const cards = requestsForOwnerOf(guessInputs(evidence, {}, deletedEvidence));
  expect(cards).toHaveLength(1);
  expect(cards[0]?.said?.text).toBe(M1_TEXT);
});

test("item 1: deleting the message holding the quote drops the quote and hides the guess card", async () => {
  seedToldLifeUnit();
  const evidence = [{ quote: M1_TEXT, unit: toldUnit.id }];
  const d = writeDeletion({ oldHashes: [toldUnit.hash], refs: [M1_REF] });
  const deletedEvidence = await deletedQuotesOf(
    evidence,
    () => null,
    emptyTruth,
    d
  );
  expect(deletedEvidence.has(quoteKeyOf(toldUnit.id, M1_TEXT))).toBe(true);
  const cards = requestsForOwnerOf(guessInputs(evidence, {}, deletedEvidence));
  expect(cards).toHaveLength(0);
});

test("item 1: cutting words from the quote drops the quote and hides the guess card", async () => {
  seedToldLifeUnit();
  const evidence = [{ quote: M1_TEXT, unit: toldUnit.id }];
  const start = M1_TEXT.indexOf("lantern maker");
  const d = writeDeletion({
    cuts: [cutOf(M1_REF, M1_TEXT, start, start + "lantern maker".length)],
    oldHashes: [toldUnit.hash],
  });
  const deletedEvidence = await deletedQuotesOf(
    evidence,
    () => null,
    emptyTruth,
    d
  );
  expect(deletedEvidence.has(quoteKeyOf(toldUnit.id, M1_TEXT))).toBe(true);
  const cards = requestsForOwnerOf(guessInputs(evidence, {}, deletedEvidence));
  expect(cards).toHaveLength(0);
});

test("item 1: deleting the whole unit drops the quote and hides the guess card", async () => {
  seedToldLifeUnit();
  const evidence = [{ quote: M1_TEXT, unit: toldUnit.id }];
  const d = writeDeletion({ refs: [toldUnit.id] });
  const deletedEvidence = await deletedQuotesOf(
    evidence,
    () => null,
    emptyTruth,
    d
  );
  expect(deletedEvidence.has(quoteKeyOf(toldUnit.id, M1_TEXT))).toBe(true);
  const cards = requestsForOwnerOf(
    guessInputs(evidence, { deleted: new Set([toldUnit.id]) }, deletedEvidence)
  );
  expect(cards).toHaveLength(0);
});

test("item 1: deleting ANOTHER message in the same chat keeps the untouched quote and card", async () => {
  seedToldLifeUnit();
  const evidence = [{ quote: M1_TEXT, unit: toldUnit.id }];
  const d = writeDeletion({ oldHashes: [toldUnit.hash], refs: [M2_REF] });
  const deletedEvidence = await deletedQuotesOf(
    evidence,
    () => null,
    emptyTruth,
    d
  );
  expect(deletedEvidence.has(quoteKeyOf(toldUnit.id, M1_TEXT))).toBe(false);
  const cards = requestsForOwnerOf(guessInputs(evidence, {}, deletedEvidence));
  expect(cards).toHaveLength(1);
  expect(cards[0]?.said?.text).toBe(M1_TEXT);
});

// --- Item 2: supersessions.jsonl `why` ---

test("item 2: whyNow blanks why when either observation is deleted and keeps it otherwise", () => {
  const row: { by: string; observation: string; why: string | null } = {
    by: "obs_000000000002",
    observation: "obs_000000000001",
    why: "secret deleted reason",
  };
  expect(whyNow(row, new Set(["obs_000000000001"]))).toEqual({
    ...row,
    why: null,
  });
  expect(whyNow(row, new Set(["obs_000000000002"]))).toEqual({
    ...row,
    why: null,
  });
  expect(whyNow(row, new Set(["obs_000000000099"]))).toEqual(row);
});

// --- Item 3: verdicts.jsonl `topics` and `reason` ---

test("item 3: readVerdicts and verdictOf drop deleted units and oldHashes", () => {
  const vKept: Verdict = {
    area: null,
    hash: "1111111111111111",
    importance: 3,
    madeBy: { ...madeBy, engine: "claude", model: "test" },
    reason: "kept reason",
    schemaVersion: 1,
    topics: ["kept-topic"],
    type: "news",
    unit: "unit_111111111111",
    when: "2026-10-14",
  };
  const vGone: Verdict = {
    ...vKept,
    hash: "2222222222222222",
    reason: "deleted reason",
    topics: ["gone-topic"],
    unit: "unit_222222222222",
  };
  const vCut: Verdict = {
    ...vKept,
    hash: "3333333333333333",
    reason: "cut reason",
    topics: ["cut-topic"],
    unit: "unit_333333333333",
  };
  appendJsonl(VERDICTS, Verdict, [vKept, vGone, vCut]);
  const d = deletionsOf([
    delCorrection({
      oldHashes: ["3333333333333333"],
      refs: ["unit_222222222222"],
    }),
  ]);
  const vs = readVerdicts(d);
  const rawVs = readVerdictsRaw();
  expect(
    verdictOf(vs, { ...toldUnit, hash: "1111111111111111", id: vKept.unit })
  ).toBeDefined();
  expect(
    verdictOf(vs, { ...toldUnit, hash: "2222222222222222", id: vGone.unit })
  ).toBeUndefined();
  expect(
    verdictOf(vs, { ...toldUnit, hash: "3333333333333333", id: vCut.unit })
  ).toBeUndefined();
  // Raw cache keeps the oldHash verdict so episodes never re-judge it on every run.
  expect(
    verdictOf(rawVs, { ...toldUnit, hash: "3333333333333333", id: vCut.unit })
  ).toBeDefined();
});

test("item 3: topicsOf omits deleted units and units whose hash is in oldHashes", () => {
  const { db } = openMemoryStore(INDEX);
  try {
    db.run(
      "insert into units values ('unit_kept', '2026-10-14', 'whatsapp', 'Kept', 3, 'chat', null, 'lantern', 1, 'k1')"
    );
    db.run(
      "insert into units values ('unit_gone', '2026-10-14', 'whatsapp', 'Gone', 3, 'chat', null, 'lantern', 1, 'k2')"
    );
    db.run(
      "insert into units values ('unit_oldhash', '2026-10-14', 'whatsapp', 'Cut', 3, 'chat', null, 'lantern', 1, 'k3')"
    );
    db.run("insert into unit_topics values ('unit_kept', 'lantern')");
    db.run("insert into unit_topics values ('unit_gone', 'lantern')");
    db.run("insert into unit_topics values ('unit_oldhash', 'lantern')");
    db.run(
      "insert into unit_lines values ('unit_kept', '2026-10-14', 'whatsapp', 0, ?)",
      [JSON.stringify({ hash: "aaaa1111bbbb2222" })]
    );
    db.run(
      "insert into unit_lines values ('unit_oldhash', '2026-10-14', 'whatsapp', 0, ?)",
      [JSON.stringify({ hash: "cccc3333dddd4444" })]
    );
  } finally {
    db.close();
  }
  appendJsonl(CORRECTIONS, Correction, [
    delCorrection({ oldHashes: ["cccc3333dddd4444"], refs: ["unit_gone"] }),
  ]);
  expect(topicsOf(undefined)).toContain("- lantern: 1");
  const tagged = topicsOf("lantern");
  expect(tagged).toContain('1 units tagged "lantern"');
  expect(tagged).toContain("unit_kept");
  expect(tagged).not.toContain("unit_gone");
  expect(tagged).not.toContain("unit_oldhash");
});

// --- Item 4: unresolved.jsonl `nameAsWritten` ---

test("item 4: readUnresolvedPeople drops rows whose unit, observation, or words were deleted", async () => {
  const { db } = openMemoryStore(INDEX);
  try {
    db.run(
      "insert into observation_lines (id, month, unit, date, at, channel, type, source_ref, importance, when_day, made_run, made_hash, raw_json) values ('obs_cut', '2026-10', 'unit_live', '2026-10-14', '2026-10-14T10:00:00.000Z', 'whatsapp', 'news', 'm1', 2, null, 'r1', 'eeee5555ffff6666', '{}')"
    );
    db.run(
      "insert into unit_lines values ('unit_spk_cut', '2026-10-14', 'whatsapp', 0, ?)",
      [JSON.stringify({ hash: "eeee5555ffff6666" })]
    );
  } finally {
    db.close();
  }
  const baseRow = {
    at: "2026-10-14T10:00:00.000Z",
    date: "2026-10-14",
    schemaVersion: 1 as const,
  };
  appendJsonl(UNRESOLVED, Unresolved, [
    {
      ...baseRow,
      nameAsWritten: "KeptPerson",
      observation: "obs_kept",
      unit: "unit_live",
      via: "model",
    },
    {
      ...baseRow,
      nameAsWritten: "UnitGone",
      observation: "obs_u_gone",
      unit: "unit_gone",
      via: "model",
    },
    {
      ...baseRow,
      nameAsWritten: "ObsGone",
      observation: "obs_gone",
      unit: "unit_live",
      via: "model",
    },
    {
      ...baseRow,
      nameAsWritten: "ObsCut",
      observation: "obs_cut",
      unit: "unit_live",
      via: "model",
    },
    {
      ...baseRow,
      nameAsWritten: "SpeakerCut",
      unit: "unit_spk_cut",
      via: "speaker",
    },
  ]);
  appendJsonl(CORRECTIONS, Correction, [
    delCorrection({
      oldHashes: ["eeee5555ffff6666"],
      refs: ["unit_gone", "obs_gone"],
    }),
  ]);
  const rows = await readUnresolvedPeople();
  expect(rows.map((r) => r.nameAsWritten)).toEqual(["KeptPerson"]);
});

// --- Item 5: mentions (derived) ---

test("item 5: readMentions drops deleted units and deleted/cut messages while keeping untouched ones", async () => {
  seedToldLifeUnit();
  mkdirSync(MENTIONS, { recursive: true });
  writeFileSync(
    mentionsPath("2026-10"),
    JSON.stringify(
      MentionsFile.parse({
        built: "2026-10-15T00:00:00.000Z",
        days: {
          "2026-10-14": [
            {
              at: M1_AT,
              by: "person:owner",
              line: M1_TEXT,
              quote: "Sam the lantern maker",
              unit: toldUnit.id,
              who: "Sam",
            },
            {
              at: M2_AT,
              by: "person:owner",
              line: M2_TEXT,
              quote: "blue toolbox",
              unit: toldUnit.id,
              who: "Toolbox",
            },
            {
              at: M1_AT,
              by: "person:owner",
              line: "Secret deleted unit",
              quote: "Secret deleted unit",
              unit: "unit_00000000gone",
              who: "Ghost",
            },
          ],
        },
      })
    )
  );
  const d = writeDeletion({
    oldHashes: [toldUnit.hash],
    refs: [M1_REF, "unit_00000000gone"],
  });
  const kept = await readMentions(["2026-10"], d);
  expect(kept?.["2026-10-14"]?.map((m) => m.who)).toEqual(["Toolbox"]);
  expect((await readMentionsOn("2026-10-14", d)).map((m) => m.who)).toEqual([
    "Toolbox",
  ]);
});

// --- Unreached units must never be read or dropped ---

test("unreached: with an unrelated deletion present, an untouched quote from an unreadable unit stays", async () => {
  const d = writeDeletion({ refs: ["unit_00000000other"] });
  const quote = "untouched quote from unreadable unit";
  const evidence = [{ quote, unit: "unit_00000000nope" }];
  const deletedEvidence = await deletedQuotesOf(
    evidence,
    () => null,
    emptyTruth,
    d
  );
  expect(deletedEvidence.has(quoteKeyOf("unit_00000000nope", quote))).toBe(
    false
  );
});

test("unreached: with an unrelated deletion present, a voice guess whose quote is a summary (not spoken words) stays", async () => {
  const chapter = unitFixture({
    date: "2026-10-14",
    end: "2026-10-14T10:10:00.000Z",
    id: "unit_00000000vc01",
    key: "c-kept",
    start: "2026-10-14T10:00:00.000Z",
    summary: "Summary about the quiet garden",
  });
  const s = voiceStore();
  apply(
    s,
    pageFixture({
      conversations: [conversation("c-other"), conversation("c-kept")],
      turns: [
        turnFixture(0, "2026-10-14T10:00:00.000Z", null, null, "c-other"),
        {
          ...turnFixture(1, "2026-10-14T10:02:00.000Z", null, null, "c-kept"),
          text: "completely different spoken transcript words",
        },
      ],
    })
  );
  const storeSpy = spyOn(voiceStores, "withCaughtUpStore").mockImplementation(
    (r) => Promise.resolve(r(s))
  );
  const spokenSpy = spyOn(unitWords, "spokenLines").mockResolvedValue(
    new Map()
  );
  try {
    const d = writeDeletion({ refs: ["job-1:0@2026-10-14T10:00:00.000Z"] });
    const quote = "Summary about the quiet garden";
    const deletedEvidence = await deletedQuotesOf(
      [{ quote, unit: chapter.id }],
      () => null,
      emptyTruth,
      d,
      [chapter]
    );
    expect(deletedEvidence.has(quoteKeyOf(chapter.id, quote))).toBe(false);
    expect(spokenSpy).toHaveBeenCalledTimes(0);
  } finally {
    spokenSpy.mockRestore();
    storeSpy.mockRestore();
    s.close();
  }
});

test("unreached: with an unrelated deletion present, an unreached chat unit's words are never read", async () => {
  seedToldLifeUnit();
  const buildSpy = spyOn(buildUnits, "readBuiltFor");
  try {
    const d = writeDeletion({ refs: ["msg:whatsapp|unrelated-msg"] });
    const deletedEvidence = await deletedQuotesOf(
      [{ quote: M1_TEXT, unit: toldUnit.id }],
      () => null,
      emptyTruth,
      d,
      [toldUnit]
    );
    expect(deletedEvidence.size).toBe(0);
    expect(buildSpy).toHaveBeenCalledTimes(0);
  } finally {
    buildSpy.mockRestore();
  }
});

// --- Review-fix regressions ---

test("item 1 regression: hydrateObservationsInDb blanks `why` when r.by is only in extraObs and deleted by its message", () => {
  const { db } = openMemoryStore(INDEX);
  try {
    const oOld: Observation = {
      area: null,
      at: "2026-10-14T09:00:00.000Z",
      confidence: 0.9,
      date: "2026-10-14",
      id: "obs_00000000old1",
      importance: 3,
      madeBy: {
        engine: "claude",
        model: "test",
        prompt: "p",
        run: "r1",
        unitHash: "1111111111111111",
      },
      quote: "old fact quote",
      schemaVersion: 1,
      source: { channel: "whatsapp", ref: "msg:whatsapp|old-1" },
      speaker: "person:owner",
      subjects: ["person:owner"],
      text: "Old fact",
      type: "news",
      tz: "UTC",
      unit: "unit_00000000old1",
      validFrom: "2026-10-14",
      validTo: null,
      when: null,
    };
    const oBy = {
      ...oOld,
      at: "2026-10-14T10:00:00.000Z",
      id: "obs_00000000by01",
      quote: "secret replacement quote",
      source: { channel: "whatsapp", ref: "msg:whatsapp|secret-by" },
      text: "Secret replacement",
      unit: "unit_00000000by01",
    };
    db.run(
      "insert into unit_lines (id, date, source, is_drop, raw_json) values (?, '2026-10-14', 'whatsapp', 0, '{}')",
      [oOld.unit]
    );
    db.run(
      "insert into unit_lines (id, date, source, is_drop, raw_json) values (?, '2026-10-14', 'whatsapp', 0, '{}')",
      [oBy.unit]
    );
    db.run(
      "insert into observation_lines (id, month, unit, date, at, channel, type, source_ref, importance, when_day, made_run, made_hash, raw_json) values (?, '2026-10', ?, '2026-10-14', ?, 'whatsapp', 'news', ?, 3, null, 'r1', ?, ?)",
      [
        oBy.id,
        oBy.unit,
        oBy.at,
        oBy.source.ref,
        oBy.madeBy.unitHash,
        JSON.stringify(oBy),
      ]
    );
    db.run(
      "insert into supersession_lines (obs_id, by_id, raw_json) values (?, ?, ?)",
      [
        oOld.id,
        oBy.id,
        JSON.stringify({
          at: oBy.at,
          by: oBy.id,
          madeBy: oBy.madeBy,
          observation: oOld.id,
          schemaVersion: 1,
          validTo: "2026-10-14",
          why: "replaced by secret replacement",
        }),
      ]
    );
    const hydrated = hydrateObservationsInDb(db, [oOld], {
      corrections: [delCorrection({ refs: [oBy.source.ref] })],
    });
    expect(hydrated.statusInputs.retired.get(oOld.id)?.why).toBeNull();
  } finally {
    db.close();
  }
});

test("unindexed units share one recent scan and only deleted evidence is reached", async () => {
  rmSync(INDEX, { force: true });
  const clean = { ...toldUnit, id: "unit_00000000a02d", refs: [M2_REF] };
  mkdirSync(UNITS, { recursive: true });
  writeFileSync(
    join(UNITS, "2026-10-14.jsonl"),
    `${JSON.stringify(toldUnit)}\n${JSON.stringify(clean)}\n`
  );
  const recent = spyOn(unitReads, "readRecentUnits");
  try {
    const units = new Map<string, Unit>();
    const reached = await readReachedUnits(
      [clean.id, toldUnit.id, "unit_00000000dead"],
      writeDeletion({ refs: [M1_REF] }),
      units
    );
    expect(recent).toHaveBeenCalledTimes(1);
    expect(reached).toEqual(new Set([toldUnit.id]));
    expect(units.size).toBe(2);
    expect(units.get(clean.id)?.refs).toEqual([M2_REF]);

    writeDeletion({ refs: [clean.id] });
    expect(unitReads.readUnitDays([clean.date]).map((u) => u.id)).toEqual([
      toldUnit.id,
    ]);
  } finally {
    recent.mockRestore();
  }
});

test("item 2 regression: readReachedUnits uses extracted_lines in the index instead of scanning extracted.jsonl", async () => {
  const { db } = openMemoryStore(INDEX);
  const oldHash = "deadbeef00001111";
  try {
    db.run(
      "insert into extracted_lines (unit, at, run, unit_hash, continues, raw_json) values ('unit_00000000ext1', '2026-10-14T10:00:00.000Z', 'r1', ?, 0, '{}')",
      [oldHash]
    );
  } finally {
    db.close();
  }
  const spy = spyOn(appendedReads, "readAppendedList");
  try {
    const d = writeDeletion({
      oldHashes: [oldHash],
      refs: ["msg:whatsapp|unrelated"],
    });
    const reached = await readReachedUnits(
      ["unit_00000000ext1", "unit_00000000ext2"],
      d
    );
    expect(reached.has("unit_00000000ext1")).toBe(true);
    expect(reached.has("unit_00000000ext2")).toBe(false);
    expect(spy.mock.calls.filter((c) => c[0] === EXTRACTED)).toHaveLength(0);
  } finally {
    spy.mockRestore();
  }
});

test("item 3 regression: readUnresolvedPeople fails closed without an index, drops voice speaker rows, and handles observation ''", async () => {
  rmSync(INDEX, { force: true });
  appendJsonl(UNRESOLVED, Unresolved, [
    {
      at: "2026-10-14T10:00:00.000Z",
      date: "2026-10-14",
      nameAsWritten: "MaybeDeleted",
      observation: "obs_live",
      schemaVersion: 1,
      unit: "unit_live",
      via: "model",
    },
  ]);
  appendJsonl(CORRECTIONS, Correction, [
    delCorrection({ refs: ["unit_unrelated"] }),
  ]);
  expect(await readUnresolvedPeople()).toEqual([]);

  // Now with an index and a voice chapter holding a deleted turn, speaker and empty-observation rows drop.
  rmSync(UNRESOLVED, { force: true });
  const { db } = openMemoryStore(INDEX);
  const chapter = unitFixture({
    date: "2026-10-14",
    end: "2026-10-14T10:10:00.000Z",
    id: "unit_000000000001",
    key: "c-sp",
    start: "2026-10-14T10:00:00.000Z",
  });
  try {
    db.run(
      "insert into unit_lines (id, date, source, is_drop, raw_json) values (?, '2026-10-14', 'voice', 0, ?)",
      [chapter.id, JSON.stringify(chapter)]
    );
    db.run(
      "insert into units (id, date, source, title, importance, type, area, topics, items, chat) values (?, '2026-10-14', 'voice', 'Chapter', 3, 'conversation', 'personal', '', 1, ?)",
      [chapter.id, chapter.key]
    );
  } finally {
    db.close();
  }
  mkdirSync(UNITS, { recursive: true });
  writeFileSync(
    join(UNITS, "2026-10-14.jsonl"),
    `${JSON.stringify(chapter)}\n`
  );
  appendJsonl(UNRESOLVED, Unresolved, [
    {
      at: "2026-10-14T10:02:00.000Z",
      date: "2026-10-14",
      nameAsWritten: "SpeakerGhost",
      schemaVersion: 1,
      unit: chapter.id,
      via: "speaker",
    },
    {
      at: "2026-10-14T10:03:00.000Z",
      date: "2026-10-14",
      nameAsWritten: "EmptyObsGhost",
      observation: "",
      schemaVersion: 1,
      unit: chapter.id,
      via: "model",
    },
    {
      at: "2026-10-14T10:04:00.000Z",
      date: "2026-10-14",
      nameAsWritten: "KeptSpeaker",
      schemaVersion: 1,
      unit: "unit_00000000oksp",
      via: "speaker",
    },
  ]);
  const s = voiceStore();
  apply(
    s,
    pageFixture({
      conversations: [conversation("c-sp")],
      turns: [turnFixture(0, "2026-10-14T10:02:00.000Z", null, null, "c-sp")],
    })
  );
  const storeSpy = spyOn(voiceStores, "withCaughtUpStore").mockImplementation(
    (r) => Promise.resolve(r(s))
  );
  try {
    rmSync(CORRECTIONS, { force: true });
    writeDeletion({ refs: ["job-1:0@2026-10-14T10:02:00.000Z"] });
    const rows = await readUnresolvedPeople();
    expect(rows.map((r) => r.nameAsWritten)).toEqual(["KeptSpeaker"]);
  } finally {
    storeSpy.mockRestore();
    s.close();
  }
});

test("item 4 regression: readMentions drops a mention when its quote stands but another part of its line was cut", async () => {
  seedToldLifeUnit();
  mkdirSync(MENTIONS, { recursive: true });
  writeFileSync(
    mentionsPath("2026-10"),
    JSON.stringify(
      MentionsFile.parse({
        built: "2026-10-15T00:00:00.000Z",
        days: {
          "2026-10-14": [
            {
              at: M1_AT,
              by: "person:owner",
              line: M1_TEXT,
              quote: "Sam the lantern maker",
              unit: toldUnit.id,
              who: "Sam",
            },
          ],
        },
      })
    )
  );
  // Cut a different part of M1_TEXT ("at dawn" instead of "Sam the lantern maker").
  const from = M1_TEXT.indexOf("at dawn");
  const d = writeDeletion({
    cuts: [cutOf(M1_REF, M1_TEXT, from, from + "at dawn".length)],
    oldHashes: [toldUnit.hash],
  });
  expect(await readMentionsOn("2026-10-14", d)).toEqual([]);
});
