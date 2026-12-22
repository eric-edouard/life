import { describe, expect, it, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { iso } from "../../core/clock";
import { readSettings, setSettings } from "../../core/settings";
import type { ModelAnalysisResult } from "../../records/model-analysis-result";
import { unit, verdict } from "../../test-data/record-fixtures";
import { loadTruth } from "../identity/read-truth";
import { readConfirmedArrivals } from "../people/read-replies";
import { storeReply } from "../people/store-reply";
import { EXTRACTED, MEMORY, READ_REPLIES } from "../store/memory-paths";
import type { Evidence } from "../units/gather";
import { gather } from "../units/gather";
import { appendVerdicts } from "../units/record-verdicts";
import type { Built } from "../units/units";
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
    .map((l) => JSON.parse(l).unit as string);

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
  const ask = spyOn(llm, "askOnce").mockImplementation((async (o: {
    input: { episodes: { units: { id: string }[] }[] };
  }) => {
    const ids = o.input.episodes.flatMap((e) => e.units.map((u) => u.id));
    if (ids.includes(b.unit.id)) {
      // B's call waits until A's lane has ended, then the run is "killed" in it.
      await aLane;
      aWritten = extractedUnits();
      throw new Error("killed");
    }
    return { observations: [] };
  }) as never);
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
  ask: ReturnType<typeof spyOn>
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
