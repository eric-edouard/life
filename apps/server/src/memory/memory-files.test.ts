import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appendJsonl, writeWhole } from "../core/files";
import { FactCheck, FactCheckAnswer } from "../records/fact-check";
import {
  type Correction,
  Extracted,
  type Observation,
  type Supersession,
} from "../records/observation";
import { madeBy, unit as unitFixture } from "../test-data/record-fixtures";
import { type Deletions, NO_DELETIONS } from "./deletions";
import { buildIndex } from "./index-writer";
import {
  answeredFactCheckCorrections,
  answeredFactChecks,
  EPISODES,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  hiding,
  INDEX,
  isCurrent,
  latestBy,
  liveUnits,
  newSince,
  OBSERVATIONS,
  type ObservationStatusInputs,
  observationStatusOf,
  readEpisodes,
  readFactCheckAnswers,
  readIndex,
  readLiveUnits,
  readObservationStatusInputs,
  readObservations,
  readOrigins,
  readUnit,
  readUnits,
  readUnitsFor,
  shownOf,
  standingReadings,
  UNITS,
} from "./memory-files";
import { knownOn } from "./page-format";
import { outdatedBy, retiredBy } from "./retirements";

const obs = (id: string, unit: string, unitHash: string, run = "r1") =>
  ({ id, madeBy: { run, unitHash }, unit }) as Observation;
const read = (unit: string, unitHash: string, run = "r1") =>
  ({ run, unit, unitHash }) as Extracted;

test("a continued reading leaves the readings before it standing; a whole re-read after them replaces all, and a line from before `lines` still reads as read whole", () => {
  const ids = (ledger: Extracted[]) => {
    const c = {
      live: new Set(["unit_1"]),
      standing: standingReadings(ledger),
    };
    return [
      obs("f1", "unit_1", "h1", "r1"),
      obs("f2", "unit_1", "h2", "r2"),
      obs("f3", "unit_1", "h3", "r3"),
      obs("f4", "unit_1", "h4", "r4"),
    ]
      .filter((x) => isCurrent(c, x))
      .map((x) => x.id);
  };
  const cont = (hash: string, run: string) =>
    ({ ...read("unit_1", hash, run), continues: true }) as Extracted;
  // Three readings, each continuing the one before: all stand.
  expect(
    ids([read("unit_1", "h1", "r1"), cont("h2", "r2"), cont("h3", "r3")])
  ).toEqual(["f1", "f2", "f3"]);
  // A whole re-read after them replaces all three.
  expect(
    ids([
      read("unit_1", "h1", "r1"),
      cont("h2", "r2"),
      cont("h3", "r3"),
      read("unit_1", "h4", "r4"),
    ])
  ).toEqual(["f4"]);
  // A line written before `lines` and `continues` existed parses, and stands alone.
  const old = Extracted.parse({
    at: "2026-10-10T02:00:00.000Z",
    observations: 1,
    prompt: "memory-extract.v6",
    run: "r1",
    schemaVersion: 1,
    unit: "unit_1",
    unitHash: "h1",
  });
  expect(old.lines).toBeUndefined();
  expect(old.continues).toBeUndefined();
  expect(ids([old, cont("h2", "r2")])).toEqual(["f1", "f2"]);
  expect(ids([cont("h2", "r2"), old])).toEqual(["f1"]);
});

test("a fact of a continued reading is new since its own night, and the first reading's facts are not", () => {
  const cite = (id: string, run: string, ref: string) =>
    ({ id, madeBy: { run }, source: { ref } }) as Observation;
  const all = [
    cite("f1", "2026-10-15T20-00-00.000Z", "m2"),
    cite("f2", "2026-10-16T05-00-00.000Z", "m6"),
  ];
  const isNew = newSince(all, "2026-10-15T21:00:00.000Z");
  expect(all.filter(isNew).map((o) => o.id)).toEqual(["f2"]);
});

test("a unit re-extracted under another hash or prompt keeps only its latest facts; a unit never extracted keeps all; a gone or dropped unit none", () => {
  const all = [
    obs("old", "unit_1", "h1"),
    obs("new", "unit_1", "h2"),
    obs("other", "unit_2", "h1"),
    obs("loose", "unit_3", "h1"),
    obs("v1", "unit_4", "h1"),
    obs("v2", "unit_4", "h1", "r2"),
    obs("cut", "unit_5", "h1"),
  ];
  const ledger = [
    read("unit_1", "h1"),
    read("unit_2", "h1"),
    read("unit_1", "h2"),
    read("unit_4", "h1"),
    read("unit_4", "h1", "r2"),
  ];
  const c = {
    live: new Set(["unit_1", "unit_2", "unit_3", "unit_4"]),
    standing: standingReadings(ledger),
  };
  expect(all.filter((x) => isCurrent(c, x)).map((x) => x.id)).toEqual([
    "new",
    "other",
    "loose",
    "v2",
  ]);
});

test("new since the last good night means a line first cited since: a re-read is not new, a grown chat-day's new message is", () => {
  const cites = (id: string, ref: string, run: string) =>
    ({ ...obs(id, "unit_chat", "h", run), source: { ref } }) as Observation;
  const LAST = "2026-10-17T02-00-10.000Z";
  const NOON = "2026-10-17T13-00-10.000Z";
  const TONIGHT = "2026-10-18T02-00-10.000Z";
  const all = [
    cites("ask", "msg_ask", LAST),
    // Tonight's re-read of the same chat-day: the same fact re-made, and one re-worded, from the line already cited.
    cites("ask", "msg_ask", TONIGHT),
    cites("ask-reworded", "msg_ask", TONIGHT),
    // A hand run's line counts in tonight's report; so does the message the chat-day grew by.
    cites("noon", "msg_noon", NOON),
    cites("reply", "msg_reply", TONIGHT),
  ];
  expect(
    all.filter(newSince(all, "2026-10-17T02:04:00.000Z")).map((o) => o.id)
  ).toEqual(["noon", "reply"]);
  expect(all.filter(newSince(all))).toHaveLength(5);
});

// Where each observation stands, as the index, a page and the status reads see it. The fixture covers every rule: hidden
// everywhere, hidden on one page, an id written again by a re-extraction, retired (the first supersession wins),
// retired and hidden on a page, a unit never extracted, a unit gone, a claim he rated outdated (retired by itself).
const JEROME = "person:jerome";
const line = (id: string, unit: string, unitHash = "h1", run = "r1") =>
  ({
    ...obs(id, unit, unitHash, run),
    source: { channel: "voice", ref: "x" },
    subjects: [],
    validTo: null,
  }) as unknown as Observation;
const fixture = {
  corrections: [
    { at: "t", kind: "wrong", observations: ["B"] },
    { at: "t", kind: "not-important", observations: ["C", "R"], page: JEROME },
  ] as Correction[],
  extracted: [
    read("unit_1", "h1"),
    read("unit_2", "h1"),
    read("unit_2", "h2", "r2"),
  ],
  list: [
    line("A", "unit_1"),
    line("B", "unit_1"),
    line("C", "unit_1"),
    line("D", "unit_2"),
    line("D", "unit_2", "h2", "r2"),
    line("E", "unit_2", "h2", "r2"),
    line("R", "unit_2", "h2", "r2"),
    line("L", "unit_9"),
    line("G", "unit_8"),
    line("O", "unit_1"),
  ],
  live: new Set(["unit_1", "unit_2", "unit_9"]),
  retired: new Map<string, Supersession>(
    (
      [
        ["E", "F"],
        ["R", "F"],
      ] as const
    ).map(([id, by]) => [
      id,
      {
        at: "t",
        by,
        page: JEROME,
        validTo: "2026-10-01",
        why: "w",
      } as Supersession,
    ])
  ).set(
    "O",
    outdatedBy(
      answeredFactCheckCorrections(
        latestBy(
          [
            { answer: "outdated", at: "2026-10-19T08:00:00Z", ref: "O" },
          ] as FactCheckAnswer[],
          (r) => r.ref
        )
      )
    )[0] as Supersession
  ),
};

test("the index, the pages and the status reads agree on where each observation stands", async () => {
  const { index, onPage, statusReads } = await view(fixture);
  expect(index).toEqual([
    { id: "A", superseded_by: null, valid_to: null },
    { id: "C", superseded_by: null, valid_to: null },
    { id: "D", superseded_by: null, valid_to: null },
    { id: "E", superseded_by: "F", valid_to: "2026-10-01" },
    { id: "L", superseded_by: null, valid_to: null },
    { id: "O", superseded_by: "O", valid_to: "2026-10-19" },
    { id: "R", superseded_by: "F", valid_to: "2026-10-01" },
  ]);
  // On Jérôme's page: what it may cite, and whether it can be new there (a retired one only stays cited).
  expect(onPage(JEROME)).toEqual([
    ["A", "new"],
    ["D", "new"],
    ["E", "cited"],
    ["L", "new"],
    ["O", "cited"],
  ]);
  // A line he deleted from the page this run hides its observation there before the ledger has it.
  const deleted = {
    at: "t",
    kind: "not-important",
    observations: ["A"],
    page: JEROME,
  } as Correction;
  expect(onPage(JEROME, [deleted]).map(([id]) => id)).toEqual([
    "D",
    "E",
    "L",
    "O",
  ]);
  expect(onPage("area:home")).toEqual([
    ["A", "new"],
    ["C", "new"],
    ["D", "new"],
    ["E", "cited"],
    ["R", "cited"],
    ["L", "new"],
    ["O", "cited"],
  ]);
  expect(statusReads).toEqual([
    "A active",
    "B hidden wrong",
    `C active hiddenOn ${JEROME}`,
    "D replaced r2",
    "D active",
    "E retired F",
    `R retired F hiddenOn ${JEROME}`,
    "L active",
    "G gone",
    "O retired O",
  ]);
});

/** The fixture as each reader takes it: `observationsNow` and `buildIndex`, a page (`knownOn`), the status reads. */
async function view(f: typeof fixture) {
  const statusInputs = {
    corrections: f.corrections,
    live: f.live,
    retired: f.retired,
    standing: standingReadings(f.extracted),
  };
  const shown = shownOf(f.list, statusInputs);
  const path = join(await mkdtemp(join(tmpdir(), "life-state-")), "i.sqlite");
  buildIndex(shown, path, statusInputs);
  const db = new Database(path, { readonly: true });
  const index = db
    .query("select id, superseded_by, valid_to from observations order by id")
    .all();
  db.close();
  const onPage = (page: string, found: Correction[] = []) => {
    const known = knownOn(
      shown,
      { ...statusInputs, corrections: [...f.corrections, ...found] },
      page
    );
    return shown
      .filter((x) => known.byId.has(x.id))
      .map((x) => [x.id, known.retired.has(x.id) ? "cited" : "new"]);
  };
  const statusReads = f.list.map((x) => {
    const s = observationStatusOf(x, statusInputs);
    const on = s.hiddenOn ?? [];
    return [
      x.id,
      s.state,
      s.correction ?? s.by,
      on.length > 0 && `hiddenOn ${on}`,
    ]
      .filter(Boolean)
      .join(" ");
  });
  return { index, onPage, statusReads };
}

test("deleted beats hidden, gone, replaced and retired: a fact read from words he deleted is gone, never history", () => {
  const x = {
    ...obs("obs_000000000001", "unit_1", "h1"),
    source: { channel: "whatsapp", ref: "m1" },
    subjects: [],
    validTo: null,
  } as unknown as Observation;
  const at = (
    over: Partial<ObservationStatusInputs>
  ): ObservationStatusInputs => ({
    corrections: [],
    live: new Set(["unit_1"]),
    retired: new Map(),
    standing: new Map(),
    ...over,
  });
  const deletions = (over: Partial<Deletions> = {}) =>
    ({
      ...NO_DELETIONS,
      ...over,
    }) as Deletions;
  // The line it cites, its unit, its id or the hash it was read under: gone, whatever else says where it stands.
  for (const d of [
    deletions({ refs: new Set(["m1"]) }),
    deletions({ refs: new Set(["unit_1"]) }),
    deletions({ refs: new Set(["obs_000000000001"]) }),
    deletions({ oldHashes: new Set(["h1"]) }),
  ]) {
    expect(observationStatusOf(x, at({ deleted: d }))).toEqual({
      state: "deleted",
    });
  }
  expect(
    observationStatusOf(
      x,
      at({
        corrections: [
          { at: "t", kind: "wrong", observations: [x.id] },
        ] as Correction[],
        deleted: deletions({ refs: new Set(["m1"]) }),
        live: new Set(),
      })
    )
  ).toEqual({ state: "deleted" });
  // Another line, another unit, another hash: as it was.
  expect(
    observationStatusOf(
      x,
      at({
        deleted: deletions({
          oldHashes: new Set(["h9"]),
          refs: new Set(["m9"]),
        }),
      })
    )
  ).toEqual({ hiddenOn: [], state: "active" });
});

test("hidden beats gone beats replaced beats retired beats active", () => {
  const x = obs("obs_000000000001", "unit_1", "h1");
  const at = (
    over: Partial<ObservationStatusInputs>
  ): ObservationStatusInputs => ({
    corrections: [],
    live: new Set(["unit_1"]),
    retired: new Map(),
    standing: new Map(),
    ...over,
  });
  const wrong = (page?: string) =>
    ({ at: "t", kind: "wrong", observations: [x.id], page }) as Correction;
  const retired = new Map([
    [x.id, { at: "t", by: "obs_000000000002" } as Supersession],
  ]);
  const standing = new Map([["unit_1", [read("unit_1", "other", "r2")]]]);
  expect(observationStatusOf(x, at({}))).toEqual({
    hiddenOn: [],
    state: "active",
  });
  expect(observationStatusOf(x, at({ retired }))).toMatchObject({
    by: "obs_000000000002",
    state: "retired",
  });
  expect(observationStatusOf(x, at({ retired, standing })).state).toBe(
    "replaced"
  );
  expect(
    observationStatusOf(x, at({ live: new Set(), retired, standing })).state
  ).toBe("gone");
  expect(
    observationStatusOf(x, at({ corrections: [wrong()], retired, standing }))
  ).toMatchObject({ correction: "wrong", state: "hidden" });
});

test("hiding gives each correction hiding an id once, in his order, from one index per list", () => {
  const c = (at: string, observations: string[], kind = "wrong") =>
    ({ at, kind, observations }) as Correction;
  const list = [
    c("t1", ["A", "A", "B"]),
    c("t2", ["A"], "outdated"),
    c("t3", ["A"], "not-important"),
  ];
  expect(hiding(list, "A").map((h) => h.at)).toEqual(["t1", "t3"]);
  expect(hiding(list, "B").map((h) => h.at)).toEqual(["t1"]);
  expect(hiding(list, "C")).toEqual([]);
});

test("a retirement stands only while its replacement is current; the first one recorded wins", () => {
  const s = (observation: string, by: string) =>
    ({ by, observation }) as Supersession;
  const list = [s("A", "gone"), s("A", "B"), s("A", "C"), s("D", "gone")];
  const retired = retiredBy(list, new Set(["B", "C"]));
  expect([...retired].map(([id, x]) => [id, x.by])).toEqual([["A", "B"]]);
});

test("a claim he rated false or partly is hidden as wrong, with his why, until an undo or a later answer takes it back", () => {
  const at = "2026-10-19T08:00:00Z";
  const rate = (
    claim: string,
    answer: FactCheckAnswer["answer"],
    note?: string
  ) => ({ answer, at, note, ref: claim, schemaVersion: 1 }) as FactCheckAnswer;
  const wrong = answeredFactCheckCorrections(
    latestBy(
      [
        rate("obs_a", "false"),
        rate("obs_b", "false"),
        rate("obs_b", null),
        rate("obs_c", "false"),
        rate("obs_c", "true"),
        rate("ep_d", "skip"),
        rate("ep_e", "false"),
        rate("obs_f", "partly", "it was Tuesday, not Monday"),
      ],
      (r) => r.ref
    )
  );
  expect(
    wrong.flatMap((c) => (c.kind === "wrong" ? c.observations : []))
  ).toEqual(["obs_a", "ep_e", "obs_f"]);
  expect(wrong.map((c) => c.note)).toEqual([
    "rated false",
    "rated false",
    "rated partly: it was Tuesday, not Monday",
  ]);
});

test("audit-7-close-kept-promise: a promise he says he kept is retired by itself with his words, as history, not wrong or hidden", () => {
  const kept = {
    at: "2026-10-27T14:50:00Z",
    kind: "outdated",
    note: "it's already done",
    observations: ["obs_a"],
    schemaVersion: 1,
  } as Correction;
  const s = {
    corrections: [kept],
    live: new Set(["unit_1"]),
    retired: retiredBy(outdatedBy([kept]), new Set(["obs_a"])),
    standing: new Map(),
  } as ObservationStatusInputs;
  expect(observationStatusOf(obs("obs_a", "unit_1", "h1"), s)).toEqual({
    at: "2026-10-27T14:50:00Z",
    by: "obs_a",
    hiddenOn: [],
    page: undefined,
    state: "retired",
    validTo: "2026-10-27",
    why: "it's already done",
  });
});

test("a claim he rated outdated is retired by itself, as history, not wrong; an undo lifts it, extraction's retirement wins", () => {
  const rate = (claim: string, answer: FactCheckAnswer["answer"]) =>
    ({
      answer,
      at: "2026-10-19T08:00:00Z",
      ref: claim,
      schemaVersion: 1,
    }) as FactCheckAnswer;
  const x = obs("obs_a", "unit_1", "h1");
  const statusInputs = (
    ratings: FactCheckAnswer[],
    first: Supersession[] = []
  ) =>
    ({
      corrections: [],
      live: new Set(["unit_1"]),
      retired: retiredBy(
        [
          ...first,
          ...outdatedBy(
            answeredFactCheckCorrections(latestBy(ratings, (r) => r.ref))
          ),
        ],
        new Set(["obs_a", "obs_b"])
      ),
      standing: new Map(),
    }) as ObservationStatusInputs;
  const outdated = statusInputs([rate("obs_a", "outdated")]);
  expect(observationStatusOf(x, outdated)).toEqual({
    at: "2026-10-19T08:00:00Z",
    by: "obs_a",
    hiddenOn: [],
    page: undefined,
    state: "retired",
    validTo: "2026-10-19",
    why: "rated outdated",
  });
  expect(
    answeredFactCheckCorrections(
      latestBy([rate("obs_a", "outdated")], (r) => r.ref)
    ).map((c) => c.kind)
  ).toEqual(["outdated"]);
  expect(
    observationStatusOf(
      x,
      statusInputs([rate("obs_a", "outdated"), rate("obs_a", null)])
    ).state
  ).toBe("active");
  const closed = { by: "obs_b", observation: "obs_a" } as Supersession;
  expect(
    observationStatusOf(x, statusInputs([rate("obs_a", "outdated")], [closed]))
  ).toMatchObject({ by: "obs_b", state: "retired" });
});

test("a fact check is rated only once he was shown it, with his why; the eval reads partly and skip as nothing, outdated as true", async () => {
  const shown = (ref: string) => ({
    at: "2026-10-29T21:00:00Z",
    date: "2026-10-28",
    group: "episodes" as const,
    kind: "fact" as const,
    ref,
    schemaVersion: 1 as const,
    source: null,
    text: `fact ${ref}`,
    units: ["unit_000000000000"],
  });
  const [right, half, old, passed] = [
    "obs_fac700000001",
    "obs_fac700000002",
    "obs_fac700000003",
    "obs_fac700000004",
  ] as const;
  await appendJsonl(FACT_CHECKS, FactCheck, [
    shown(right),
    shown(half),
    shown(old),
    shown(passed),
  ]);
  const answer = (ref: string, a: FactCheckAnswer["answer"], note?: string) =>
    appendJsonl(FACT_CHECK_ANSWERS, FactCheckAnswer, [
      {
        answer: a,
        at: "2026-10-30T09:00:00.000Z",
        ...(note ? { note } : {}),
        ref,
        schemaVersion: 1,
      },
    ]);
  answer(right, "true");
  answer(half, "partly", "it was Tuesday");
  answer(old, "outdated");
  answer(passed, "skip");
  expect(readFactCheckAnswers().get(half)?.note).toBe("it was Tuesday");
  const facts = new Map(answeredFactChecks().map((f) => [f.id, f]));
  expect([right, half, old, passed].map((r) => facts.get(r)?.true)).toEqual([
    true,
    undefined,
    true,
    undefined,
  ]);
  expect(facts.get(old)?.outdated).toBe(true);
});

test("the live units read only each line's id and drop: the same set as the whole units parsed, dropped ones left out", async () => {
  const days = [
    [
      unitFixture({ date: "2026-10-01", id: "unit_0000000000a1" }),
      unitFixture({
        date: "2026-10-01",
        drop: "noise",
        id: "unit_0000000000a2",
      }),
      unitFixture({
        date: "2026-10-01",
        id: "unit_0000000000a3",
        marked: ["conv-1#1"],
      }),
    ],
    [
      unitFixture({
        date: "2026-10-02",
        drop: "noise",
        id: "unit_0000000000b1",
      }),
    ],
    [
      unitFixture({
        date: "2026-10-03",
        id: "unit_0000000000c1",
        summary: "a chapter",
      }),
      unitFixture({ date: "2026-10-03", id: "unit_0000000000c2" }),
    ],
  ];
  mkdirSync(UNITS, { recursive: true });
  try {
    for (const units of days) {
      writeFileSync(
        join(UNITS, `${units[0]?.date}.jsonl`),
        `${units.map((u) => JSON.stringify(u)).join("\n\n")}\n`
      );
    }
    const live = await readLiveUnits();
    expect(live).toEqual(liveUnits(await readUnits()));
    expect([...live].sort()).toEqual([
      "unit_0000000000a1",
      "unit_0000000000a3",
      "unit_0000000000c1",
      "unit_0000000000c2",
    ]);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
  }
});

test("unit references read only indexed or cited days; a missing index entry checks only recent days; origins preserve standing", async () => {
  const indexed = unitFixture({ date: "2001-10-20", id: "unit_00000000000a" });
  const newer = unitFixture({ date: "2026-10-21", id: "unit_00000000000b" });
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(dirname(INDEX), { recursive: true });
  try {
    for (const u of [indexed, newer]) {
      writeFileSync(join(UNITS, `${u.date}.jsonl`), `${JSON.stringify(u)}\n`);
    }
    // Historical files unrelated to a reference must never be opened, including for a missing id.
    writeFileSync(join(UNITS, "1999-01-01.jsonl"), "not JSON\n");
    for (let day = 1; day <= 7; day += 1) {
      writeFileSync(
        join(UNITS, `2026-10-${String(day + 10).padStart(2, "0")}.jsonl`),
        "\n"
      );
    }
    const statusInputs = {
      corrections: [],
      live: new Set<string>(),
      retired: new Map(),
      standing: new Map(),
    };
    buildIndex([], INDEX, statusInputs, [{ unit: indexed }]);
    expect(
      readUnitsFor([indexed.id, newer.id], [newer.date, newer.date])
    ).toEqual([indexed, newer]);
    expect(readUnitsFor(["unit_00000000000c"])).toEqual([]);
    expect(await readUnit(indexed.id)).toEqual(indexed);
    expect(await readUnit(newer.id)).toEqual(newer);
    expect(await readUnit("unit_00000000000c")).toBeUndefined();
    rmSync(join(UNITS, "1999-01-01.jsonl"));
    const fact = (id: string, unitId: string): Observation => ({
      area: null,
      at: "2026-10-20T10:00:00.000Z",
      confidence: 1,
      date: "2026-10-20",
      id,
      importance: 2,
      madeBy: { ...madeBy, unitHash: indexed.hash },
      quote: "q",
      schemaVersion: 1,
      source: { channel: "voice", ref: "j:0@x" },
      speaker: "person:me",
      subjects: [],
      text: "t",
      type: "to_do",
      tz: "UTC",
      unit: unitId,
      validFrom: null,
      validTo: null,
      when: null,
    });
    const facts = [
      fact("obs_00000000000a", indexed.id),
      fact("obs_00000000000b", "unit_0000000000ff"),
    ];
    mkdirSync(OBSERVATIONS, { recursive: true });
    writeFileSync(
      join(OBSERVATIONS, "2026-10.jsonl"),
      `${facts.map((o) => JSON.stringify(o)).join("\n\n")}\n`
    );
    const origins = await readOrigins();
    expect(origins.get("2026-10.jsonl")?.map((o) => o.n)).toEqual([0, 2]);
    expect(await readObservationStatusInputs([])).toEqual(
      await readObservationStatusInputs([], Promise.resolve(facts))
    );
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(OBSERVATIONS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("readObservations reads an observation month once, then its new lines, and a rewrite whole", async () => {
  const monthLine = (id: string, text: string) =>
    `${JSON.stringify({
      area: null,
      at: "2026-10-20T10:00:00.000Z",
      confidence: 1,
      date: "2026-10-20",
      id,
      importance: 2,
      madeBy: { model: "m", prompt: "p", run: "r", unitHash: "h" },
      quote: "q",
      schemaVersion: 1,
      source: { channel: "voice", ref: "j:0@x" },
      speaker: "person:me",
      subjects: [],
      text,
      type: "to_do",
      tz: "UTC",
      unit: "unit_0000000000aa",
      validFrom: null,
      validTo: null,
      when: null,
    })}\n`;
  const file = join(OBSERVATIONS, "2026-10.jsonl");
  const texts = async () => (await readObservations()).map((o) => o.text);
  mkdirSync(OBSERVATIONS, { recursive: true });
  try {
    writeFileSync(file, monthLine("obs_00000000000a", "one"));
    expect(await texts()).toEqual(["one"]);
    expect(await texts()).toEqual(["one"]);
    appendFileSync(file, monthLine("obs_00000000000b", "two"));
    expect(await texts()).toEqual(["one", "two"]);
    // Same size, other content, rewritten as a rewrite is (`writeWhole`): read again whole.
    writeWhole(
      file,
      [
        monthLine("obs_00000000000a", "uno"),
        monthLine("obs_00000000000b", "dos"),
      ].join("")
    );
    expect(await texts()).toEqual(["uno", "dos"]);
  } finally {
    rmSync(OBSERVATIONS, { force: true, recursive: true });
  }
});

test("readIndex takes no async read: the index closes when the read returns", () => {
  // @ts-expect-error a promise would settle after the index is closed (`bun run check` types this file)
  const refused = () => readIndex(async () => 1);
  expect(refused).toBeFunction();
});

test("an episode day is parsed again once rewritten, and an unchanged one hands back the same rows", async () => {
  const dayLine = (title: string) =>
    `${JSON.stringify({ copies: [], day: "2026-10-20", end: null, id: "ep_000000000001", importance: 1, madeBy, people: [], place: null, schemaVersion: 1, start: null, title, units: ["unit_000000000001"], what: "They talk.", within: null })}\n`;
  const path = join(EPISODES, "2026-10-20.jsonl");
  mkdirSync(EPISODES, { recursive: true });
  try {
    writeFileSync(path, dayLine("Lunch"));
    const first = await readEpisodes();
    expect(first.map((m) => m.title)).toEqual(["Lunch"]);
    expect((await readEpisodes())[0]).toBe(first[0]);
    writeFileSync(path, dayLine("Dinner out"));
    expect((await readEpisodes()).map((m) => m.title)).toEqual(["Dinner out"]);
  } finally {
    rmSync(EPISODES, { force: true, recursive: true });
  }
});
