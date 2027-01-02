import { describe, expect, it, spyOn, test } from "bun:test";
import {
  mkdirSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { iso } from "../../core/clock";
import { readSettings, setSettings } from "../../core/settings";
import type { LocalPhotoCall } from "../../models/providers/local-photo";
import type { ModelAnalysisResult } from "../../records/model-analysis-result";
import { madeBy, unit, verdict } from "../../test-data/record-fixtures";
import { loadTruth } from "../identity/read-truth";
import { readObservationsForExtract } from "../index/memory-reads";
import { peopleReadsOf } from "../people/people-reads";
import { readPeople } from "../people/read-people";
import { readConfirmedArrivals } from "../people/read-replies";
import { storeReply } from "../people/store-reply";
import {
  CORRECTIONS,
  EXTRACTED,
  MEMORY,
  OBSERVATIONS,
  READ_REPLIES,
  SUPERSESSIONS,
  UNITS,
} from "../store/memory-paths";
import { gather } from "../units/gather";
import type { Evidence } from "../units/gather";
import { appendVerdicts } from "../units/record-verdicts";
import type { Built } from "../units/units";
import { linesHashOf } from "../units/units";
import { earliestInputAtOf, extract } from "./extract";

const noMatters = { endStepsOnRecords: () => [], mattersSince: () => [] };

/** A kept note on `date`, its one line `words` long enough that two notes never share a call (extraction's 40,000-character budget). */
const note = (id: string, date: string, words: string) => {
  const text = `${words} `.repeat(30_000 / words.length);
  const u = unit({
    date,
    end: `${date}T09:00:00.000Z`,
    id,
    key: `note-${id}`,
    source: "notes",
    start: `${date}T09:00:00.000Z`,
  });
  return {
    messages: [
      { at: u.start, fromMe: true, id: `${id}-m`, sender: "me", text },
    ],
    text,
    unit: u,
  };
};

const extractedUnits = () =>
  readFileSync(EXTRACTED, "utf8")
    .trim()
    .split("\n")
    .map((l) => z.object({ unit: z.string() }).parse(JSON.parse(l)).unit);

test("extract-killed-lane-resumes-without-calls: a lane's reading is down as it ends, so a run killed in another lane re-reads only that lane's units", async () => {
  const { sources } = readSettings();
  const a = note("unit_00000000ee01", "2026-10-20", "Fixed the gate.");
  const b = note("unit_00000000ee02", "2026-10-21", "Painted the shed.");
  const llm = await import("../../models/llm");
  let aWritten: string[] = [];
  // A's lane ending is the trigger B's call waits on: the reading written with A's unit in it.
  const reading = await import("./record-reading");
  const { recordReading } = reading;
  let aDown: () => void = () => undefined;
  const aLane = new Promise<void>((resolve) => {
    aDown = () => resolve();
  });
  const writes = spyOn(reading, "recordReading").mockImplementation(
    (o: Parameters<typeof recordReading>[0]) => {
      const out = recordReading(o);
      if (existsSync(EXTRACTED) && extractedUnits().includes(a.unit.id)) {
        aDown();
      }
      return out;
    }
  );
  const ExtractInput = z.object({
    episodes: z.array(
      z.object({ units: z.array(z.object({ id: z.string() })) })
    ),
  });
  function answer(o: LocalPhotoCall): Promise<string>;
  function answer(
    o: Parameters<typeof llm.askOnce>[0],
    retried?: boolean
  ): Promise<unknown>;
  async function answer(
    o: Parameters<typeof llm.askOnce>[0] | LocalPhotoCall
  ): Promise<unknown> {
    const ids = ExtractInput.parse(o.input).episodes.flatMap((e) =>
      e.units.map((u) => u.id)
    );
    if (ids.includes(b.unit.id)) {
      // B's call waits until A's lane has ended, then the run is "killed" in it.
      await aLane;
      aWritten = extractedUnits();
      throw new Error("killed");
    }
    return { observations: [] };
  }
  const ask = spyOn(llm, "askOnce").mockImplementation(answer);
  try {
    setSettings({ sources: [] });
    appendVerdicts([verdict(a.unit), verdict(b.unit)]);
    const evidence = {
      ...(await gather(
        { from: "2026-10-20", to: "2026-10-21" },
        { resolve: () => null, truth: await loadTruth() },
        { files: false }
      )),
      built: [a, b],
    };
    expect(await extract(evidence, noMatters)).toMatchObject({
      failed: 1,
      read: 1,
    });
    // A's lane was written before B's call ended.
    expect(aWritten).toEqual([a.unit.id]);
    expect(ask).toHaveBeenCalledTimes(2);

    ask.mockClear();
    ask.mockResolvedValue({ observations: [] });
    expect(await extract(evidence, noMatters)).toMatchObject({ read: 1 });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(extractedUnits()).toEqual([a.unit.id, b.unit.id]);

    // Unchanged: no call, nothing written.
    ask.mockClear();
    const before = readFileSync(EXTRACTED, "utf8");
    expect(await extract(evidence, noMatters)).toMatchObject({ read: 0 });
    expect(ask).not.toHaveBeenCalled();
    expect(readFileSync(EXTRACTED, "utf8")).toBe(before);
  } finally {
    ask.mockRestore();
    writes.mockRestore();
    setSettings({ sources });
    for (const f of [EXTRACTED, join(MEMORY, "verdicts.jsonl")]) {
      rmSync(f, { force: true });
    }
  }
});

const REPLAY_HASH = "aaaaaaaaaaaaaaaa";
const LOW_LEFT_REPLY: ConfirmReplyPayload = {
  event: "no",
  inProgress: [],
  left: [{ kind: "ask", priority: "low", what: "check" }],
};
const EMPTY_LEFT_REPLY: ConfirmReplyPayload = {
  event: "no",
  inProgress: [],
  left: [],
};

type ConfirmReplyPayload = Extract<
  ModelAnalysisResult,
  { read: "arrival_confirm" }
>["reply"];

interface StoredConfirmSpec {
  at: string;
  firstAt: string;
  messages: string[];
  prompt?: string;
  reply: ConfirmReplyPayload;
  unitId: string;
}

const chatUnit = (id: string, date: string, start: string): Built => {
  const u = unit({
    date,
    end: start,
    id,
    key: `chat-${id}`,
    source: "whatsapp",
    start,
  });
  return {
    messages: [
      {
        at: start,
        fromMe: false,
        id: `${id}-m`,
        sender: "+33600000002",
        text: "Please confirm the time.",
      },
    ],
    text: "Please confirm the time.",
    unit: u,
  };
};

const storeConfirmSpec = (spec: StoredConfirmSpec): void => {
  storeReply(
    {
      at: spec.at,
      madeBy: {
        engine: "codex",
        model: "test",
        prompt: spec.prompt ?? "memory-arrival-confirm.v3",
        run: "r1",
      },
      messages: spec.messages,
      people: [],
      promptDigest: REPLAY_HASH,
      read: "arrival_confirm",
      reply: spec.reply,
      schemaVersion: 1,
      starts: [0],
      unit: spec.unitId,
    },
    spec.firstAt
  );
};

const REPLAY_CONFIRM_SPECS: readonly StoredConfirmSpec[] = [
  // Cross-month pre-v3 confirm filed in 2026-10, confirmed in 2026-11.
  {
    at: "2026-11-01T00:10:00.000Z",
    firstAt: "2026-10-31T23:50:00.000Z",
    messages: ["whatsapp|m-legacy"],
    prompt: "memory-arrival-confirm.v1",
    reply: { isActionable: true },
    unitId: "unit_00000000ef01",
  },
  // Low-priority v3 left: kept for extraction despite wakes === false.
  {
    at: "2026-11-15T10:05:00.000Z",
    firstAt: "2026-11-15T10:00:00.000Z",
    messages: ["whatsapp|m-low"],
    reply: LOW_LEFT_REPLY,
    unitId: "unit_00000000ef02",
  },
  // Shared last message across two units: newer low-only left wins and clears wakes.
  {
    at: "2026-11-20T10:05:00.000Z",
    firstAt: "2026-11-20T10:00:00.000Z",
    messages: ["whatsapp|m-shared-extract"],
    prompt: "memory-arrival-confirm.v2",
    reply: { isActionable: true },
    unitId: "unit_00000000ef03",
  },
  {
    at: "2026-11-21T10:05:00.000Z",
    firstAt: "2026-11-21T10:00:00.000Z",
    messages: ["whatsapp|m-ctx", "whatsapp|m-shared-extract"],
    reply: LOW_LEFT_REPLY,
    unitId: "unit_00000000ef04",
  },
  // Non-confirmations must never promote low-importance units.
  {
    at: "2026-12-01T10:05:00.000Z",
    firstAt: "2026-12-01T10:00:00.000Z",
    messages: ["whatsapp|m-empty"],
    reply: EMPTY_LEFT_REPLY,
    unitId: "unit_00000000ef05",
  },
  {
    at: "2026-12-02T10:05:00.000Z",
    firstAt: "2026-12-02T10:00:00.000Z",
    messages: ["whatsapp|m-false"],
    prompt: "memory-arrival-confirm.v2",
    reply: { isActionable: false },
    unitId: "unit_00000000ef06",
  },
];

const REPLAY_TRIGGER_LINE: ModelAnalysisResult = {
  at: "2026-12-02T10:05:00.000Z",
  madeBy: {
    model: "apple-on-device",
    os: "made-up-os",
    prompt: "memory-arrival-trigger.v2",
    run: "r1",
  },
  messages: ["whatsapp|m-trigger"],
  promptDigest: REPLAY_HASH,
  read: "arrival_trigger",
  reply: { author: "person", quote: "Please confirm the time." },
  schemaVersion: 1,
  starts: [0],
  unit: "unit_00000000ef06",
};

const seedConfirmationReplay = (units: Built[]): void => {
  for (const spec of REPLAY_CONFIRM_SPECS) {
    storeConfirmSpec(spec);
  }
  storeReply(REPLAY_TRIGGER_LINE, "2026-12-02T10:00:00.000Z");
  appendVerdicts(
    units.map((b, i) => verdict(b.unit, { importance: i % 2 === 0 ? 0 : 1 }))
  );
};

const makeReplayUnits = (): {
  all: Built[];
  empty: Built;
  legacy: Built;
  low: Built;
  notActionable: Built;
  replaced: Built;
  winner: Built;
} => {
  const legacy = chatUnit(
    "unit_00000000ef01",
    "2026-10-31",
    "2026-10-31T23:50:00.000Z"
  );
  const low = chatUnit(
    "unit_00000000ef02",
    "2026-11-15",
    "2026-11-15T10:00:00.000Z"
  );
  const replaced = chatUnit(
    "unit_00000000ef03",
    "2026-11-20",
    "2026-11-20T10:00:00.000Z"
  );
  const winner = chatUnit(
    "unit_00000000ef04",
    "2026-11-21",
    "2026-11-21T10:00:00.000Z"
  );
  const empty = chatUnit(
    "unit_00000000ef05",
    "2026-12-01",
    "2026-12-01T10:00:00.000Z"
  );
  const notActionable = chatUnit(
    "unit_00000000ef06",
    "2026-12-02",
    "2026-12-02T10:00:00.000Z"
  );
  return {
    all: [legacy, low, replaced, winner, empty, notActionable],
    empty,
    legacy,
    low,
    notActionable,
    replaced,
    winner,
  };
};

const replayEvidenceOf = async (built: Built[]): Promise<Evidence> => ({
  at: new Date(),
  built,
  conversations: [],
  engine: undefined,
  events: [],
  failed: [],
  fileEvents: [],
  fileLines: new Map(),
  files: undefined,
  read: {},
  skipped: [],
  truth: await loadTruth(),
  window: { from: "2026-10-31", to: "2026-12-02" },
});

const cleanupReplayFiles = async (): Promise<void> => {
  await rm(READ_REPLIES, { force: true, recursive: true });
  await rm(EXTRACTED, { force: true });
  await rm(join(MEMORY, "verdicts.jsonl"), { force: true });
};

const executeReplay = async (
  all: Built[],
  ask: { mock: { calls: unknown[][] }; mockClear: () => void }
): Promise<{
  confirmed: ReturnType<typeof readConfirmedArrivals>;
  first: Awaited<ReturnType<typeof extract>>;
  from: number | undefined;
  repeat: Awaited<ReturnType<typeof extract>>;
  repeatCalls: number;
  written: string[];
}> => {
  await cleanupReplayFiles();
  seedConfirmationReplay(all);
  const from = earliestInputAtOf(all);
  const evidence = await replayEvidenceOf(all);
  const first = await extract(evidence, noMatters);
  const written = extractedUnits();
  ask.mockClear();
  return {
    confirmed: readConfirmedArrivals(iso(from ?? 0)),
    first,
    from,
    repeat: await extract(evidence, noMatters),
    repeatCalls: ask.mock.calls.length,
    written,
  };
};

const runConfirmationReplay = async (
  all: Built[]
): Promise<Awaited<ReturnType<typeof executeReplay>>> => {
  const ask = spyOn(
    await import("../../models/llm"),
    "askOnce"
  ).mockResolvedValue({ observations: [] });
  try {
    return await executeReplay(all, ask);
  } finally {
    ask.mockRestore();
    await cleanupReplayFiles();
  }
};

describe("historical confirmation extraction replay", () => {
  it("keeps low-priority and legacy confirmations across months without waking low-only units or calling the model on repeat", async () => {
    const units = makeReplayUnits();
    const keptIds = [
      units.legacy.unit.id,
      units.low.unit.id,
      units.winner.unit.id,
    ];
    const result = await runConfirmationReplay(units.all);
    expect({
      extractionIds: result.confirmed.map((a) => a.unit),
      from: result.from,
      wakingIds: result.confirmed.filter((a) => a.wakes).map((a) => a.unit),
    }).toStrictEqual({
      extractionIds: keptIds,
      from: Date.parse("2026-10-31T23:50:00.000Z"),
      wakingIds: [units.legacy.unit.id],
    });
    expect({
      first: result.first,
      repeat: result.repeat,
      repeatCalls: result.repeatCalls,
      written: result.written,
    }).toMatchObject({
      first: { kept: keptIds.length, read: keptIds.length, unkept: 0 },
      repeat: {
        cached: keptIds.length,
        kept: keptIds.length,
        read: 0,
        unkept: 0,
      },
      repeatCalls: 0,
      written: keptIds,
    });
  });
});

test("bounded extraction resumes with the next whole unit and drains without duplicates", async () => {
  const built = [
    note("unit_00000000ec01", "2026-11-01", "Fixed the gate."),
    note("unit_00000000ec02", "2026-11-02", "Painted the shed."),
  ];
  using ask = spyOn(
    await import("../../models/llm"),
    "askOnce"
  ).mockResolvedValue({ observations: [] });
  try {
    appendVerdicts(built.map(({ unit }) => verdict(unit)));
    const evidence = await replayEvidenceOf(built);
    for (const calls of [1, 1, 0]) {
      expect(await extract(evidence, noMatters, 1)).toMatchObject({
        calls,
        failed: 0,
      });
    }
    expect(ask).toHaveBeenCalledTimes(2);
    expect(extractedUnits()).toEqual(built.map((b) => b.unit.id));
  } finally {
    await cleanupReplayFiles();
  }
});

test("prospective v12: settled v11 units make zero calls and keep their retirements; a grown v11 unit is read whole with v12, sees its retired fact (not owner-outdated ones), and v10 is read again", async () => {
  const { sources } = readSettings();
  const chatDay = (id: string, date: string, texts: string[]): Built => {
    const messages = texts.map((text, n) => ({
      at: `${date}T1${n}:00:00.000Z`,
      fromMe: true,
      id: `${id}-m${n}`,
      known: true,
      sender: "me",
      text,
    }));
    const b: Built = {
      messages,
      text: texts.join("\n"),
      unit: unit({
        date,
        end: `${date}T1${messages.length - 1}:00:00.000Z`,
        id,
        key: `chat-${id}`,
        source: "imessage",
        start: `${date}T10:00:00.000Z`,
      }),
    };
    return { ...b, unit: { ...b.unit, hash: linesHashOf(b, messages.length) } };
  };
  const oldUnit = chatDay("unit_00000000ed01", "2026-10-01", [
    "Old plan for Lantern.",
  ]);
  const settledA = chatDay("unit_00000000ed02", "2026-11-26", [
    "First settled line.",
  ]);
  const settledB = chatDay("unit_00000000ed03", "2026-11-27", [
    "Second settled line.",
  ]);
  const oldV10 = chatDay("unit_00000000ed04", "2026-11-28", [
    "Held by v10 prompt.",
  ]);
  const grownV11Before = chatDay("unit_00000000ed05", "2026-11-29", [
    "Initial Lantern note.",
  ]);
  const grownV11After = chatDay("unit_00000000ed05", "2026-11-29", [
    "Initial Lantern note.",
    "Updated Lantern plan is confirmed.",
  ]);
  const makeObs = (
    id: string,
    b: Built,
    run: string,
    prompt: string,
    text: string
  ) => ({
    about: "person:me",
    area: null,
    at: `${b.unit.date}T10:00:00.000Z`,
    confidence: 0.9,
    date: b.unit.date,
    id,
    importance: 2,
    madeBy: { ...madeBy, prompt, run, unitHash: b.unit.hash },
    modality: "fact",
    quote: b.messages[0]?.text ?? text,
    schemaVersion: 1,
    source: { channel: "imessage", ref: `imessage:${id}` },
    speaker: "person:me",
    subjects: ["person:me"],
    text,
    type: "choice",
    tz: "UTC",
    unit: b.unit.id,
    validFrom: null,
    validTo: null,
    when: null,
  });
  const obsOld = makeObs(
    "obs_00000000ed01",
    oldUnit,
    "run-old",
    "memory-extract.v11",
    "Old plan for Lantern."
  );
  const obsOldOutdated = makeObs(
    "obs_00000000ed06",
    oldUnit,
    "run-old",
    "memory-extract.v11",
    "Owner marked this outdated later."
  );
  const obsA = makeObs(
    "obs_00000000ed02",
    settledA,
    "run-v11-a",
    "memory-extract.v11",
    "First settled fact."
  );
  const obsB = makeObs(
    "obs_00000000ed03",
    settledB,
    "run-v11-b",
    "memory-extract.v11",
    "Second settled fact."
  );
  const obsGrown = makeObs(
    "obs_00000000ed05",
    grownV11Before,
    "run-v11-g",
    "memory-extract.v11",
    "Initial Lantern note."
  );
  const line = (x: object) => `${JSON.stringify(x)}\n`;
  const extractedLine = (b: Built, run: string, prompt: string, lines = 1) => ({
    at: `${b.unit.date}T12:00:00.000Z`,
    lines,
    observations: 1,
    prompt,
    run,
    schemaVersion: 1,
    unit: b.unit.id,
    unitHash: b.unit.hash,
  });
  const seenCalls: {
    prior: string[];
    units: string[];
  }[] = [];
  const llm = await import("../../models/llm");
  // Overloaded as `askOnce` is, so the mock needs no assertion.
  type Options = Parameters<typeof llm.askOnce>[0];
  function answer(o: LocalPhotoCall): Promise<string>;
  function answer(o: Options): Promise<unknown>;
  function answer(o: Options | LocalPhotoCall): Promise<unknown> {
    const raw =
      typeof o.input === "object" && o.input !== null
        ? new Map(Object.entries(o.input))
        : new Map<string, unknown>();
    const episodesRaw: unknown = raw.get("episodes");
    const priorRaw: unknown = raw.get("prior");
    const episodes = Array.isArray(episodesRaw) ? episodesRaw : [];
    const prior = Array.isArray(priorRaw) ? priorRaw : [];
    const idOf = (x: unknown) =>
      typeof x === "object" &&
      x !== null &&
      "id" in x &&
      typeof x.id === "string"
        ? [x.id]
        : [];
    const units = episodes.flatMap((e: unknown) =>
      typeof e === "object" &&
      e !== null &&
      "units" in e &&
      Array.isArray(e.units)
        ? e.units.flatMap(idOf)
        : []
    );
    seenCalls.push({
      prior: prior.flatMap(idOf),
      units,
    });
    if (units.includes(grownV11After.unit.id)) {
      return Promise.resolve({
        observations: [
          {
            about: "person:me",
            area: null,
            confidence: 0.9,
            importance: 2,
            line: 1,
            modality: "fact",
            quote: "Updated Lantern plan is confirmed.",
            replaces: [obsOld.id],
            subjects: ["person:me"],
            text: "Updated Lantern plan is confirmed.",
            type: "choice",
            unit: grownV11After.unit.id,
            validFrom: null,
            validTo: null,
            when: null,
          },
        ],
      });
    }
    return Promise.resolve({ observations: [] });
  }
  using ask = spyOn(llm, "askOnce").mockImplementation(answer);
  try {
    setSettings({ sources: [] });
    mkdirSync(UNITS, { recursive: true });
    mkdirSync(OBSERVATIONS, { recursive: true });
    for (const b of [oldUnit, settledA, settledB, oldV10, grownV11Before]) {
      writeFileSync(join(UNITS, `${b.unit.date}.jsonl`), line(b.unit));
    }
    writeFileSync(
      join(OBSERVATIONS, "2026-10.jsonl"),
      [obsOld, obsOldOutdated].map(line).join("")
    );
    writeFileSync(
      join(OBSERVATIONS, "2026-11.jsonl"),
      [obsA, obsB, obsGrown].map(line).join("")
    );
    writeFileSync(
      EXTRACTED,
      [
        extractedLine(oldUnit, "run-old", "memory-extract.v11"),
        extractedLine(settledA, "run-v11-a", "memory-extract.v11"),
        extractedLine(settledB, "run-v11-b", "memory-extract.v11"),
        extractedLine(oldV10, "run-v10", "memory-extract.v10"),
        extractedLine(grownV11Before, "run-v11-g", "memory-extract.v11"),
      ]
        .map(line)
        .join("")
    );
    writeFileSync(
      SUPERSESSIONS,
      [
        {
          at: "2026-11-27T12:00:00.000Z",
          by: obsB.id,
          madeBy,
          observation: obsA.id,
          schemaVersion: 1,
          validTo: "2026-11-27",
          why: "settled retirement",
        },
        {
          at: "2026-11-29T12:00:00.000Z",
          by: obsGrown.id,
          madeBy,
          observation: obsOld.id,
          schemaVersion: 1,
          validTo: "2026-11-29",
          why: "earlier v11 retirement",
        },
        {
          at: "2026-11-29T12:00:00.000Z",
          by: obsGrown.id,
          madeBy,
          observation: obsOldOutdated.id,
          schemaVersion: 1,
          validTo: "2026-11-29",
          why: "retired before owner outdated it",
        },
      ]
        .map(line)
        .join("")
    );
    // Owner marked `obsOldOutdated` outdated AFTER `obsGrown` had retired it first.
    writeFileSync(
      CORRECTIONS,
      line({
        at: "2026-11-30T10:00:00.000Z",
        kind: "outdated",
        note: "no longer true",
        observations: [obsOldOutdated.id],
        schemaVersion: 1,
      })
    );

    // (a) Settled v11 units linked by a retirement: zero calls, retirement stands.
    appendVerdicts([
      verdict(settledA.unit),
      verdict(settledB.unit),
      verdict(oldV10.unit),
      verdict(grownV11After.unit),
    ]);
    expect(
      await extract(await replayEvidenceOf([settledA, settledB]), noMatters)
    ).toMatchObject({ cached: 2, calls: 0, read: 0 });
    expect(ask).not.toHaveBeenCalled();
    const afterSettled = await readObservationsForExtract(
      peopleReadsOf(await readPeople()),
      {
        priorFromDay: "2026-10-01",
        priorSubjects: [],
        recentFromDay: "2026-10-01",
        unitIds: [settledA.unit.id, settledB.unit.id],
      }
    );
    expect(afterSettled.statusInputs.retired.get(obsA.id)?.by).toBe(obsB.id);

    // (b) & (c) Grown v11 unit is read whole with v12, sees `obsOld` (not `obsOldOutdated`), and retires it again; v10 is read again.
    expect(
      await extract(
        await replayEvidenceOf([settledA, settledB, oldV10, grownV11After]),
        noMatters
      )
    ).toMatchObject({ added: 1, cached: 2, read: 2, retired: 1 });
    const grownCall = seenCalls.find((c) =>
      c.units.includes(grownV11After.unit.id)
    );
    expect(grownCall?.prior).toContain(obsOld.id);
    expect(grownCall?.prior).not.toContain(obsOldOutdated.id);
    expect(seenCalls.some((c) => c.units.includes(oldV10.unit.id))).toBe(true);
    expect(
      seenCalls.some(
        (c) =>
          c.units.includes(settledA.unit.id) ||
          c.units.includes(settledB.unit.id)
      )
    ).toBe(false);
    const extractedRows = readFileSync(EXTRACTED, "utf8")
      .trim()
      .split("\n")
      .map((l): { continues?: true; prompt: string; unit: string } => {
        const parsed: unknown = JSON.parse(l);
        if (typeof parsed !== "object" || parsed === null) {
          throw new Error("bad extracted row");
        }
        const fields = new Map(Object.entries(parsed));
        return {
          ...(fields.get("continues") === true
            ? { continues: true as const }
            : {}),
          prompt: String(fields.get("prompt")),
          unit: String(fields.get("unit")),
        };
      });
    const grownRow = extractedRows.findLast(
      (r) => r.unit === grownV11After.unit.id
    );
    expect(grownRow?.prompt).toStartWith("memory-extract.v12");
    expect(grownRow?.continues).toBeUndefined();
    const afterGrown = await readObservationsForExtract(
      peopleReadsOf(await readPeople()),
      {
        priorFromDay: "2026-10-01",
        priorSubjects: [],
        recentFromDay: "2026-10-01",
        unitIds: [oldUnit.unit.id, grownV11After.unit.id],
      }
    );
    expect(afterGrown.statusInputs.retired.get(obsOld.id)?.by).not.toBe(
      obsGrown.id
    );
    expect(afterGrown.statusInputs.retired.get(obsOld.id)?.by).toBeDefined();
  } finally {
    setSettings({ sources });
    await cleanupReplayFiles();
    for (const f of [UNITS, OBSERVATIONS, SUPERSESSIONS, CORRECTIONS]) {
      rmSync(f, { force: true, recursive: true });
    }
  }
});
