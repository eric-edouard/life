import {
  afterAll,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test as it,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY, SECOND } from "../../core/clock";
import { LOG_DIR } from "../../core/log";
import { readSettings, settings, setSettings } from "../../core/settings";
import {
  isCitedOnlyByFrozen,
  standingReadings,
} from "../../memory/corrections/status-folds";
import { loadTruth } from "../../memory/identity/read-truth";
import type { OpenRequestForOwner } from "../../memory/needs-owner/owner-request-model";
import { observationsNow } from "../../memory/observations/observations-now";
import { placed } from "../../memory/pages/page-format";
import { forReaders } from "../../memory/pages/status-inputs";
import { pagedNow } from "../../memory/people/closeness";
import { readPeople } from "../../memory/people/read-people";
import { inBatches, readsOf } from "../../memory/runs/run";
import { runId } from "../../memory/runs/run-ids";
import { recordState, scheduleAt, readState } from "../../memory/runs/schedule";
import {
  EXTRACTED,
  OBSERVATIONS,
  OUT,
  SUPERSESSIONS,
  UNITS,
} from "../../memory/store/memory-paths";
import { PROVIDERS } from "../../models/llm";
import type { Extracted } from "../../records/extracted";
import type { Observation } from "../../records/observation";
import { newSince } from "../../test-data/new-since-oracle";
import { madeBy, unit } from "../../test-data/record-fixtures";
import { runNightlyCommand } from "../commands/nightly-command";
import {
  markedSince,
  readRequestsForNightReport,
  whatIsNew,
} from "./night-reads";
import {
  dayPass,
  dropOld,
  isBackfillTurn,
  memoryTurn,
  runNight,
} from "./nightly";
import { PROCESSING_STEPS } from "./processing-steps";

// Quota is a provider boundary; these tests exercise the night without invoking an installed CLI.
const quota = spyOn(PROVIDERS.claude, "quota").mockResolvedValue(undefined);
afterAll(() => quota.mockRestore());

it("each marked unit is listed once read since the last night, with the observations citing its marked lines", (): void => {
  const u = unit({ marked: ["j:1@a", "j:2@a"] });
  const built = [
    { messages: [], text: "", unit: u },
    { messages: [], text: "", unit: unit({ id: "unit_000000000002" }) },
  ];
  const read = (at: string, id = u.id, unitHash = u.hash): Extracted => ({
    at,
    observations: 0,
    prompt: "p",
    run: "r1",
    schemaVersion: 1,
    unit: id,
    unitHash,
  });
  const latest = (...lines: Extracted[]) => standingReadings(lines);
  const held: Observation = {
    area: null,
    at: "2026-10-10T10:00:00.000Z",
    confidence: 1,
    date: "2026-10-10",
    id: "obs_000000000001",
    importance: 2,
    madeBy: { ...madeBy, unitHash: u.hash },
    quote: "He will vote for the stones.",
    schemaVersion: 1,
    source: { channel: "voice", ref: "j:2@a" },
    speaker: "person:owner",
    subjects: [],
    text: "He will vote for the stones.",
    type: "news",
    tz: "UTC",
    unit: u.id,
    validFrom: null,
    validTo: null,
    when: null,
  };
  const since = "2026-10-10T02:00:00.000Z";
  const after = latest(
    read("2026-10-10T13:00:00.000Z"),
    read("2026-10-10T13:00:00.000Z", "unit_000000000002")
  );
  expect(
    markedSince(built, after, since, [held]).map((m) => m.relation)
  ).toStrictEqual(["Shop repairs → He will vote for the stones."]);
  expect(markedSince(built, after, since, [])[0]?.relation).toBe(
    "Shop repairs → nothing held"
  );
  // Read before the last night, or since but before the mark changed its content: not listed.
  expect(
    markedSince(
      built,
      latest(read("2026-10-10T13:00:00.000Z", u.id, "unmarked0000000")),
      since,
      [held]
    )
  ).toStrictEqual([]);
  expect(
    markedSince(built, latest(read("2026-10-09T13:00:00.000Z")), since, [held])
  ).toStrictEqual([]);
});

it("while another install's watcher runs on this Mac, a tick does nothing", async (): Promise<void> => {
  const locks = await import("../../core/lock");
  const live = spyOn(locks, "holder").mockReturnValue({
    note: "/elsewhere/state",
    pid: String(process.pid),
    since: new Date("2026-11-01T00:00:00Z"),
  });
  const said = spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    expect(await runNightlyCommand(7)).toBe(0);
    expect(said.mock.calls.flat().join(" ")).toContain(
      "another Life runs here"
    );
  } finally {
    said.mockRestore();
    live.mockRestore();
  }
});

it("offline (his model provider unreachable), a tick runs nothing", async (): Promise<void> => {
  const offline = spyOn(globalThis, "fetch").mockRejectedValue(
    new TypeError("fetch failed")
  );
  const said = spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    expect(await runNightlyCommand(7)).toBe(0);
    expect(said.mock.calls.flat().join(" ")).toContain("offline: no tick");
  } finally {
    said.mockRestore();
    offline.mockRestore();
  }
});

it("the night drops run and eval folders past 30 days and log days past a year, nothing newer", async (): Promise<void> => {
  const now = new Date("2026-11-05T03:00:00Z");
  const run = (name: string, age: number, folder = "runs") => {
    const dir = join(OUT, folder, name);
    mkdirSync(dir, { recursive: true });
    const t = (now.getTime() - age * DAY) / SECOND;
    utimesSync(dir, t, t);
    return dir;
  };
  const old = run("extract-old", 31);
  const kept = run("extract-new", 29);
  const oldEval = run("eval-old", 31, "evals");
  const keptEval = run("eval-new", 29, "evals");
  mkdirSync(LOG_DIR, { recursive: true });
  writeFileSync(join(LOG_DIR, "2025-11-04.jsonl"), "");
  writeFileSync(join(LOG_DIR, "2025-11-05.jsonl"), "");
  try {
    await dropOld(now);
    expect(
      [old, kept, oldEval, keptEval].map((d) => existsSync(d))
    ).toStrictEqual([false, true, false, true]);
    expect(existsSync(join(LOG_DIR, "2025-11-04.jsonl"))).toBe(false);
    expect(existsSync(join(LOG_DIR, "2025-11-05.jsonl"))).toBe(true);
  } finally {
    rmSync(join(OUT, "runs"), { force: true, recursive: true });
    rmSync(join(OUT, "evals"), { force: true, recursive: true });
    rmSync(join(LOG_DIR, "2025-11-05.jsonl"), { force: true });
  }
});

it("the night skips publishUnits when a source failed and publishes before episodes when all succeed", async (): Promise<void> => {
  const stopped = new Error("stopped after extract");
  const mods = {
    contacts: await import("../../memory/people/contact-people-writer"),
    episodes: await import("../../memory/episodes/episodes"),
    extract: await import("../../memory/observations/extract"),
    gather: await import("../../memory/units/gather"),
    index: await import("../../memory/search/index-writer"),
    matters: await import("../../memory/matters/matters"),
    models: await import("../../models/llm"),
    recorded: await import("../../memory/units/recorded-days-writer"),
    settings: await import("../../core/settings"),
    who: await import("../../memory/people/read-people"),
    writer: await import("../../memory/units/unit-writer"),
  };
  const truth = await loadTruth();
  const people = await mods.who.readPeople();
  const matterRecords = await mods.matters.readMatterRecords(people);
  const emptyGathered = (failed: string[]) => ({
    at: new Date("2026-11-05T03:00:00.000Z"),
    built: [],
    conversations: [],
    engine: undefined,
    events: [],
    failed,
    fileEvents: [],
    fileLines: new Map(),
    files: {
      calls: 0,
      copied: 0,
      described: 0,
      failed: 0,
      failedRefs: [],
      missing: [],
      model: "test",
      ms: 0,
      read: 0,
      run: "r1",
      waiting: 0,
    },
    read: {},
    skipped: [],
    truth,
    window: { from: "2026-11-01", to: "2026-11-05" },
  });
  const gathered = spyOn(mods.gather, "gather").mockResolvedValue(
    emptyGathered(["mail"])
  );
  const published = spyOn(mods.writer, "publishUnits").mockResolvedValue(
    undefined
  );
  const episodesSpy = spyOn(mods.episodes, "episodes").mockResolvedValue({
    agreement: {
      agreement: null,
      labeled: 0,
      missing: 0,
      precision: null,
      recall: null,
    },
    calls: 0,
    days: 0,
    episodes: 0,
    failed: 0,
    invalid: 0,
    missing: 0,
    model: "test",
    ms: 0,
    people: [],
    read: 0,
    run: "r1",
    sources: {},
    units: 0,
  });
  const spies = [
    spyOn(mods.settings, "settings").mockReturnValue({
      ...readSettings(),
      engine: "claude",
      sources: [],
    }),
    spyOn(mods.who, "readPeople").mockResolvedValue(people),
    gathered,
    episodesSpy,
    spyOn(mods.extract, "extract").mockResolvedValue({
      added: 0,
      cached: 0,
      calls: 0,
      episodes: 0,
      failed: 0,
      kept: 0,
      model: "test",
      ms: 0,
      read: 0,
      rejects: 0,
      retired: 0,
      run: "r1",
      stale: 0,
      unkept: 0,
    }),
    spyOn(mods.index, "reindex").mockResolvedValue(true),
    spyOn(mods.contacts, "writeContactPeople").mockResolvedValue({
      added: 0,
      failed: 0,
    }),
    spyOn(mods.recorded, "writeRecordedDays").mockRejectedValue(stopped),
    spyOn(mods.models, "isModelProviderReachable").mockResolvedValue(false),
  ];
  const records = spyOn(mods.matters, "readMatterRecords").mockResolvedValue(
    matterRecords
  );
  const tick = scheduleAt(new Date("2026-11-05T03:00:00Z"), "UTC");
  try {
    // A source failed: no units are published.
    await runNight(7, tick, true);
    expect(published).not.toHaveBeenCalled();
    // None failed: the night publishes the units, then the episodes step reads the days.
    gathered.mockResolvedValue(emptyGathered([]));
    await runNight(7, tick, true);
    expect(published).toHaveBeenCalledTimes(1);
    const publishOrder = published.mock.invocationCallOrder[0];
    const episodeOrder = episodesSpy.mock.invocationCallOrder.at(-1);
    expect(publishOrder).toBeDefined();
    expect(episodeOrder).toBeDefined();
    if (publishOrder === undefined || episodeOrder === undefined) {
      throw new Error("Expected publish and episodes calls");
    }
    expect(publishOrder).toBeLessThan(episodeOrder);
  } finally {
    published.mockRestore();
    records.mockRestore();
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});

it("checks that cannot be read are logged and the report has none: the night is not failed", async (): Promise<void> => {
  const mods = await import("../../memory/needs-owner/owner-request-model");
  const broke = spyOn(mods, "readRequestsForOwner").mockRejectedValue(
    new Error("boom")
  );
  const errors: [string, unknown][] = [];
  try {
    const list = await readRequestsForNightReport({
      error: (e: Error, extra?: unknown) => {
        errors.push([e.message, extra]);
      },
    });
    expect(list).toStrictEqual([]);
    expect(errors).toStrictEqual([["boom", { step: "memory.nightly.checks" }]]);
  } finally {
    broke.mockRestore();
  }
});

// His word of 16 Nov 2026: "is this done?" is load. The email never asks an ending check; every other check stays.
it("the report's checks leave out the ending checks, keep every other one", async (): Promise<void> => {
  const mods = await import("../../memory/needs-owner/owner-request-model");
  const of = (group: "ending" | "name", ref: string): OpenRequestForOwner => ({
    about: [],
    agent: null,
    asker: "life",
    at: "2026-11-05T03:00:00.000Z",
    cardVersion: "v1",
    clips: [],
    confirm: [],
    context: null,
    deadline: null,
    draft: null,
    goal: null,
    group,
    isPlan: false,
    isWaitingOnOwner: true,
    kind: group === "ending" ? "ending" : "person",
    lifeLinks: [],
    likelyPeople: [],
    links: [],
    matter: null,
    notSent: null,
    onMatters: [],
    onSilence: null,
    options: [],
    pushId: `push-${ref}`,
    question: "?",
    ref,
    ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
    said: null,
    since: null,
    subject: null,
    title: ref,
  });
  const listed = spyOn(mods, "readRequestsForOwner").mockResolvedValue([
    of("ending", "obs_000000000001"),
    of("name", "person:zed"),
  ]);
  try {
    const list = await readRequestsForNightReport({
      error: () => undefined,
    });
    expect(list.map((c) => c.ref)).toStrictEqual(["person:zed"]);
  } finally {
    listed.mockRestore();
  }
});

// Regression case: spoken-conversations-skip-when-not-listening (#2958): no voice source listening skips spoken reads.

it("a night with no source runs clean", (): void => {
  const folder = mkdtempSync(join(tmpdir(), "life-night-"));
  // The report kept on the Mac is announced by osascript: a stand-in that shows nothing on the Mac running the test.
  mkdirSync(join(folder, "bin"));
  writeFileSync(join(folder, "bin", "osascript"), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
  const env = {
    ...process.env,
    // A home of its own: nothing of the Mac running the test is read.
    HOME: folder,
    LIFE_MACHINE_DIR: join(folder, "machine"),
    LIFE_OWNER_DATA_DIR: join(folder, "data"),
    LIFE_STATE_DIR: join(folder, "state"),
    NODE_ENV: "",
    PATH: `${join(folder, "bin")}:${process.env.PATH}`,
  };
  try {
    const entry = join(import.meta.dir, "../../agent-service/life-entry.ts");
    const init = Bun.spawnSync(
      ["bun", entry, "init", "--name", "Ada Example", "--engine", "later"],
      // Bounded: a synchronous spawn holds the test's own timeout off until it returns.
      { env, timeout: 25_000 }
    );
    expect(init.exitCode).toBe(0);
    // No source, and a voice server that never answers: the night reads nothing and writes no call.
    const settingsFile = join(folder, "state", "settings.json");
    const saved = {
      ...readSettings(settingsFile),
      sources: [],
      voice: { url: "http://127.0.0.1:9" },
    };
    expect(saved.aiDeferred).toBe(true);
    expect(saved.engine).toBeUndefined();
    writeFileSync(settingsFile, JSON.stringify(saved));
    const later = Bun.spawnSync(
      ["bun", entry, "memory", "nightly", "--force"],
      { env, timeout: 25_000 }
    );
    expect(later.exitCode).toBe(0);
    expect(later.stdout.toString() + later.stderr.toString()).toContain(
      "model is paused: no memory work"
    );
    const chosen = Bun.spawnSync(["bun", entry, "ai", "openrouter"], {
      env,
      timeout: 25_000,
    });
    expect(chosen.exitCode).toBe(0);
    const activated = readSettings(settingsFile);
    expect(activated.aiDeferred).toBeUndefined();
    expect(activated.engine).toBe("openrouter");
    // A previous choice has lost its promise. Across processes it spends no attempt.
    const stub = join(folder, "catalog.js");
    const model = "example/large";
    writeFileSync(
      stub,
      `
      const original=globalThis.fetch;
      globalThis.fetch=Object.assign(async (url,options)=>{
        const path=String(url);
        if (!path.startsWith("https://openrouter.ai/")) return original(url,options);
        if (options?.method==="POST") throw new Error("unexpected model call");
        const model={id:"example/large",name:"Large",context_length:300000,architecture:{input_modalities:["text","image"]},supported_parameters:["reasoning"]};
        const host={...model,tag:"example",status:0};
        return Response.json({data:path.endsWith("/models")?[model]:path.endsWith("/zdr")?[]:{endpoints:[host]}});
      },original);
    `
    );
    const run = [
      "bun",
      "--preload",
      stub,
      entry,
      "memory",
      "nightly",
      "--force",
    ];
    writeFileSync(
      settingsFile,
      JSON.stringify({ ...activated, openrouter: { model } })
    );
    const paused = Bun.spawnSync(run, { env, timeout: 30000 });
    expect(paused.exitCode).toBe(0);
    expect(paused.stdout.toString() + paused.stderr.toString()).toMatch(
      /model is paused: no memory work/
    );
    writeFileSync(
      settingsFile,
      JSON.stringify({
        ...activated,
        openrouter: { model, mayKeepCopy: [model] },
      })
    );
    const night = Bun.spawnSync(run, { env, timeout: 30_000 });
    expect(night.stdout.toString() + night.stderr.toString()).not.toContain(
      "is paused"
    );
    // Its error shown when it fails.
    expect(night.exitCode === 0 ? "" : night.stderr.toString()).toBe("");
    const log = join(folder, "state", "log");
    const lines = readdirSync(log)
      .map((f) => readFileSync(join(log, f), "utf8"))
      .join("");
    expect(lines).not.toContain("run.error");
    expect(lines).not.toContain('"outcome":"failed"');
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
}, 60_000);

it("case night-order, look-2-lone-step-never-read: the owner step look, held arrivals and the sweep run after extract and before the matters are read, the lock let go meanwhile", async (): Promise<void> => {
  const [lock, mods] = [
    await import("../../memory/store/memory-lock"),
    {
      arrival: await import("../../memory/observer/matter-arrival"),
      contacts: await import("../../memory/people/contact-people-writer"),
      episodes: await import("../../memory/episodes/episodes"),
      extract: await import("../../memory/observations/extract"),
      gather: await import("../../memory/units/gather"),
      icons: await import("../../memory/ledger/pick-icons"),
      log: await import("../../core/log"),
      matters: await import("../../memory/matters/matters"),
      models: await import("../../models/llm"),
      ownerSteps: await import("../../memory/observer/owner-step-look"),
      projects: await import("../../memory/pages/project-situations"),
      recorded: await import("../../memory/units/recorded-days-writer"),
      settings: await import("../../core/settings"),
      sweep: await import("../../memory/observer/matter-sweep"),
      who: await import("../../memory/people/read-people"),
      writer: await import("../../memory/units/unit-writer"),
    },
  ];
  const truth = await loadTruth();
  const people = await mods.who.readPeople();
  const matterRecords = await mods.matters.readMatterRecords(people);
  const order: string[] = [];
  const record = (name: string) => {
    order.push(`${name}:${lock.isLocked() ? "locked" : "free"}`);
  };
  const logged = spyOn(mods.log, "log");
  const held = spyOn(mods.arrival, "runMatterArrival").mockImplementation(
    () => {
      record("held");
      return Promise.resolve({
        applied: 0,
        appointmentReads: 0,
        items: 0,
        reviewed: false,
      });
    }
  );
  const ownerSteps = spyOn(
    mods.ownerSteps,
    "lookAtOwnerSteps"
  ).mockImplementation(() => {
    record("owner steps");
    return Promise.resolve({
      calls: 0,
      failed: 0,
      keptQuotes: 0,
      left: 0,
      tokens: { cached: 0, input: 0, output: 0 },
      unresolved: [],
      verdicts: [],
    });
  });
  const spies = [
    spyOn(mods.settings, "settings").mockReturnValue({
      ...readSettings(),
      agentService: {},
      engine: "claude",
      sources: [],
    }),
    spyOn(mods.who, "readPeople").mockResolvedValue(people),
    spyOn(mods.gather, "gather").mockResolvedValue({
      at: new Date("2026-11-05T03:00:00.000Z"),
      built: [],
      conversations: [],
      engine: undefined,
      events: [],
      failed: [],
      fileEvents: [],
      fileLines: new Map(),
      files: {
        calls: 0,
        copied: 0,
        described: 0,
        failed: 0,
        failedRefs: [],
        missing: [],
        model: "test",
        ms: 0,
        read: 0,
        run: "r1",
        waiting: 0,
      },
      read: {},
      skipped: [],
      truth,
      window: { from: "2026-11-01", to: "2026-11-05" },
    }),
    spyOn(mods.writer, "publishUnits").mockResolvedValue(undefined),
    spyOn(mods.contacts, "writeContactPeople").mockResolvedValue({
      added: 0,
      failed: 0,
    }),
    spyOn(mods.episodes, "episodes").mockImplementation(() => {
      record("episodes");
      return Promise.resolve({
        agreement: {
          agreement: null,
          labeled: 0,
          missing: 0,
          precision: null,
          recall: null,
        },
        calls: 0,
        days: 0,
        episodes: 0,
        failed: 0,
        invalid: 0,
        missing: 0,
        model: "test",
        ms: 0,
        people: [],
        read: 0,
        run: "r1",
        sources: {},
        units: 0,
      });
    }),
    spyOn(mods.extract, "extract").mockImplementation(() => {
      record("extract");
      return Promise.resolve({
        added: 0,
        cached: 0,
        calls: 0,
        episodes: 0,
        failed: 0,
        kept: 0,
        model: "test",
        ms: 0,
        read: 0,
        rejects: 0,
        retired: 0,
        run: "r1",
        stale: 0,
        unkept: 0,
      });
    }),
    held,
    spyOn(mods.sweep, "sweepMatters").mockImplementation(() => {
      record("sweep");
      return Promise.resolve({
        applied: [],
        checked: 0,
        failed: [],
        missed: [],
      });
    }),
    ownerSteps,
    spyOn(mods.matters, "readMatterRecords").mockImplementation(() => {
      record("read records");
      return Promise.resolve(matterRecords);
    }),
    // The icons read the book from the records the night already read, never a second read.
    spyOn(mods.matters, "liveMatterBook").mockImplementation(() => {
      record("book from records");
      return [];
    }),
    logged,
    spyOn(mods.matters, "readMatterBookAndRecords").mockImplementation(() => {
      record("read book");
      return Promise.resolve({
        book: [],
        ownerSteps: [],
        records: matterRecords,
      });
    }),
    spyOn(mods.icons, "pickIcons").mockImplementation(() => {
      record("icons");
      return Promise.resolve({ picked: 0 });
    }),
    spyOn(mods.projects, "projectSituations").mockRejectedValue(
      new Error("logged")
    ),
    spyOn(mods.recorded, "writeRecordedDays").mockRejectedValue(
      new Error("stopped after the matters")
    ),
    spyOn(mods.models, "isModelProviderReachable").mockResolvedValue(false),
  ];
  try {
    const tick = scheduleAt(new Date("2026-11-05T03:00:00Z"), "UTC");
    await lock.locked(() => runNight(7, tick, true));
    expect(order).toStrictEqual([
      "episodes:locked",
      "extract:locked",
      "owner steps:free",
      "held:free",
      "sweep:free",
      "read records:locked",
      "book from records:locked",
      // The open requests for the owner, for their icons and lines.
      "read records:locked",
      "book from records:locked",
      "icons:locked",
    ]);
    // Each on a gate of its own: held arrivals never use up the look's calls, nor it theirs.
    expect(ownerSteps.mock.calls[0]?.[0].mayStart).not.toBe(
      held.mock.calls[0]?.[2].mayStart
    );
    // The records and the icons' book were read cleanly: no error logged for either.
    const failedSteps = logged.mock.calls
      .filter(([event]) => event === "run.error")
      .map(([, line]) =>
        line !== undefined && "step" in line && typeof line.step === "string"
          ? line.step
          : undefined
      );
    expect(failedSteps).not.toContain("memory.matter-records");
    expect(failedSteps).not.toContain("memory.icons");
    expect(lock.isLocked()).toBe(false);
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});

it("whatisnew-same-as-before: the night's new observations, key lines, retirements and marked units read from the index equal the whole-ledger fold", async (): Promise<void> => {
  const since = "2031-07-08T00:00:00.000Z";
  const from = "2031-07-05";
  const before = { ...madeBy, run: runId(new Date("2031-07-07T00:00:00Z")) };
  const after = { ...madeBy, run: runId(new Date("2031-07-09T00:00:00Z")) };
  const u1 = unit({
    date: "2031-07-05",
    hash: "0000000000000001",
    id: "unit_000000000001",
  });
  const u2 = unit({
    date: "2031-07-08",
    hash: "0000000000000002",
    id: "unit_000000000002",
    marked: ["w2"],
  });
  const obs = (
    id: string,
    ref: string,
    made: typeof madeBy,
    over: Partial<Observation> = {}
  ): Observation => ({
    area: "area-test",
    at: "2031-07-08T19:30:00.000Z",
    confidence: 0.9,
    date: "2031-07-08",
    id,
    importance: 3,
    madeBy: { ...made, unitHash: u2.hash },
    modality: "fact",
    quote: "made up",
    schemaVersion: 1,
    source: { channel: "whatsapp", ref },
    speaker: "person:test-ana",
    subjects: [],
    text: `Fact ${id}.`,
    type: "news",
    tz: "Europe/Paris",
    unit: u2.id,
    validFrom: "2031-07-08",
    validTo: null,
    when: null,
    ...over,
  });
  const list = [
    // Old, then read again under a new run (same line: not new), then superseded by a new one.
    obs("obs_000000000001", "w1", before, {
      date: "2031-07-05",
      madeBy: { ...before, unitHash: u1.hash },
      unit: u1.id,
    }),
    obs("obs_000000000002", "w1", after, {
      madeBy: { ...after, unitHash: u1.hash },
      unit: u1.id,
    }),
    obs("obs_000000000003", "w2", after),
    // New but about a backfilled past day; new and a page line of lower importance.
    obs("obs_000000000004", "w3", after, { date: "2031-07-01" }),
    obs("obs_000000000005", "w4", after, { importance: 2 }),
  ];
  const read = (u: typeof u1, n: number) =>
    JSON.stringify({
      at: "2031-07-09T01:00:00.000Z",
      observations: n,
      prompt: madeBy.prompt,
      run: after.run,
      schemaVersion: 1,
      unit: u.id,
      unitHash: u.hash,
    });
  try {
    mkdirSync(OBSERVATIONS, { recursive: true });
    mkdirSync(UNITS, { recursive: true });
    writeFileSync(join(UNITS, "2031-07-05.jsonl"), `${JSON.stringify(u1)}\n`);
    writeFileSync(join(UNITS, "2031-07-08.jsonl"), `${JSON.stringify(u2)}\n`);
    writeFileSync(
      join(OBSERVATIONS, "2031-07.jsonl"),
      `${list.map((o) => JSON.stringify(o)).join("\n")}\n`
    );
    writeFileSync(EXTRACTED, `${read(u1, 2)}\n${read(u2, 3)}\n`);
    writeFileSync(
      SUPERSESSIONS,
      `${JSON.stringify({ at: "2031-07-09T01:00:00.000Z", by: "obs_000000000005", madeBy: after, observation: "obs_000000000001", schemaVersion: 1, validTo: "2031-07-08", why: "later news" })}\n`
    );
    const built = [{ messages: [], text: "", unit: u2 }];
    // Before: the whole ledger folded (`observationsNow`), as the night read it.
    const people = await readPeople();
    const whole = await observationsNow(people);
    const statusInputs = await forReaders(whole.statusInputs);
    const isNew = newSince(whole.all, since);
    const fresh = whole.observations.filter(
      (o) => o.date >= from && isNew(o) && !isCitedOnlyByFrozen(o, statusInputs)
    );
    const ids = new Set(fresh.map((o) => o.id));
    const { homes } = placed(
      whole.observations,
      people.truth,
      await pagedNow(people)
    );
    const was = {
      keyObservations: [...homes].flatMap(([home, lines]) =>
        lines.flatMap(({ o }) =>
          ids.has(o.id) && o.importance === 3 && !statusInputs.retired.has(o.id)
            ? [{ id: o.id, page: people.names.get(home) ?? home, text: o.text }]
            : []
        )
      ),
      marked: markedSince(
        built,
        statusInputs.standing,
        since,
        whole.observations
      ),
      observed: fresh.length,
      retired: [...statusInputs.retired.values()].filter(
        (r) => ids.has(r.by) && r.by !== r.observation
      ).length,
    };
    expect(was.observed).toBe(2);
    expect(was.retired).toBe(1);
    expect(was.marked).toHaveLength(1);
    expect(await whatIsNew(since, from, built)).toStrictEqual(was);
  } finally {
    rmSync(OBSERVATIONS, { force: true, recursive: true });
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(EXTRACTED, { force: true });
    rmSync(SUPERSESSIONS, { force: true });
  }
});

describe("dayPass", (): void => {
  const tick = scheduleAt(new Date("2026-11-05T14:00:00Z"), "UTC");
  /** One pass with every step replaced: which ran, in order, and `during` one of them. */
  const passed = async (
    during: Record<string, () => Promise<unknown>> = {},
    turn: () => Promise<unknown> = () => dayPass(7, tick)
  ) => {
    const gathering = await import("../../memory/units/gather");
    const ran: string[] = [];
    // No source is on in a test: the real gathering reads nothing.
    const gathered = spyOn(gathering, "gather");
    const spies = [
      gathered,
      ...PROCESSING_STEPS.map((s) =>
        spyOn(s, "run").mockImplementation(async () => {
          ran.push(s.name);
          await during[s.name]?.();
          return { failed: 0 };
        })
      ),
    ];
    try {
      await turn();
      return { ran, window: gathered.mock.calls[0]?.[0] };
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  };
  const ALL = [
    "units",
    "episodes",
    "extract",
    "index",
    "project-situations",
    "situations",
    "matter-episodes",
    "first-message",
  ];

  it("runs what says what is true now over the night's week, after a good night only", async (): Promise<void> => {
    recordState(tick, false);
    expect((await passed()).ran).toStrictEqual([]);
    recordState(tick, true);
    expect(await passed()).toStrictEqual({
      ran: ALL,
      window: { from: "2026-10-30", to: "2026-11-05" },
    });
  });

  it("night-cut-short-holds-no-page: a due night starts after the pages and the first message", async (): Promise<void> => {
    const dawn = scheduleAt(new Date("2026-11-06T06:00:00Z"), "UTC");
    recordState(tick, true);
    const reachable = spyOn(
      await import("../../models/llm"),
      "isModelProviderReachable"
    ).mockResolvedValue(false);
    try {
      const { ran } = await passed({}, () => memoryTurn(7, dawn, false));
      expect(ran.slice(0, ALL.length)).toStrictEqual(ALL);
      expect(ran.indexOf("matters")).toBeGreaterThanOrEqual(ALL.length);
      const forced = await passed({}, () => memoryTurn(7, dawn, true));
      expect(forced.ran.filter((s) => s === "units")).toHaveLength(1);
    } finally {
      reachable.mockRestore();
    }
  });

  it("night-cut-short-is-told: jobs that keep stopping are broken setup before a due night starts, no other card", async (): Promise<void> => {
    const dawn = scheduleAt(new Date("2026-11-06T06:00:00Z"), "UTC");
    const { readConfirmedRed } = await import("../health/broken-setup");
    const card = {
      group: "capture",
      headline: "",
      name: "Life",
      tone: "bad",
    } as const;
    const spies = [
      spyOn(await import("../status/snapshot"), "snapshot").mockResolvedValue([
        { ...card, id: "background-tasks", word: "failed" },
        { ...card, id: "whatsapp", word: "not polling" },
      ]),
      spyOn(
        await import("../../models/llm"),
        "isModelProviderReachable"
      ).mockResolvedValue(false),
    ];
    let atStart: string[] = [];
    try {
      await passed(
        {
          units: () => {
            atStart = readConfirmedRed().map((c) => c.id);
            return Promise.resolve();
          },
        },
        () => memoryTurn(7, dawn, false)
      );
      expect(atStart).toStrictEqual(["background-tasks"]);
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  });

  it("a step that fails stops no other and never fails the tick", async (): Promise<void> => {
    recordState(tick, true);
    const boom = () => Promise.reject(new Error("provider down"));
    expect((await passed({ episodes: boom })).ran).toStrictEqual(ALL);
  });

  it("memory is free while a model is asked, held while a step writes, and one call goes at a time", async (): Promise<void> => {
    recordState(tick, true);
    const lock = await import("../../memory/store/memory-lock");
    const { begin } = await import("../../memory/runs/run");
    const llm = await import("../../models/llm");
    const seen: string[] = [];
    let open = 0;
    const asked = spyOn(llm, "askOnce").mockImplementation(async () => {
      open += 1;
      seen.push(`asked:${open}:${lock.isLocked() ? "held" : "free"}`);
      await Bun.sleep(5);
      open -= 1;
      return "";
    });
    try {
      await passed({
        situations: async () => {
          const step = await begin("situation", "main", {
            prompt: "memory-situation.v6",
          });
          await inBatches([1, 2], step, async (_b, dir) => {
            await step.ask({
              dir,
              input: {},
              prompt: "memory-situation.v6",
              reads: readsOf([]),
            });
            seen.push(`wrote:${lock.isLocked() ? "held" : "free"}`);
          });
        },
      });
    } finally {
      asked.mockRestore();
    }
    expect(seen).toStrictEqual([
      "asked:1:free",
      "wrote:held",
      "asked:1:free",
      "wrote:held",
    ]);
    expect(lock.isLocked()).toBe(false);
  });
});

describe("isBackfillTurn", (): void => {
  it("backfill-turn-requires-ok-night: backfill runs after a daytime ok night, never before FIRST_HOUR or after a 3-failure night", (): void => {
    const tick10 = scheduleAt(new Date("2026-12-10T10:30:00Z"), "UTC");
    const tick04 = scheduleAt(new Date("2026-12-10T04:30:00Z"), "UTC");
    const okToday = {
      attempts: 1,
      date: "2026-12-10",
      lastAt: "2026-12-10T10:00:00Z",
      status: "ok" as const,
    };
    const failedThree = {
      attempts: 3,
      date: "2026-12-10",
      lastAt: "2026-12-10T08:00:00Z",
      status: "failed" as const,
    };
    expect(isBackfillTurn(tick10, okToday)).toBe(true);
    expect(isBackfillTurn(tick04, okToday)).toBe(false);
    expect(isBackfillTurn(tick10, failedThree)).toBe(false);
    expect(isBackfillTurn(tick10, undefined)).toBe(false);
  });
});

it("a paused model spends no nightly attempt, while the day's backup and bridge restart still run", async () => {
  setSystemTime(new Date(2028, 3, 4, 12));
  const tick = scheduleAt(new Date());
  const before = readState(tick);
  const saved = settings();
  const routes = spyOn(
    await import("../../models/runtime-auth"),
    "isMemoryModelPaused"
  ).mockResolvedValue(true);
  const online = spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  const backup = spyOn(
    await import("../backups/backup"),
    "backup"
  ).mockResolvedValue({ state: "off" });
  const bridges = spyOn(
    await import("../bridges/bridges"),
    "healBridges"
  ).mockResolvedValue(undefined);
  const past = spyOn(
    await import("../outputs/past-calendar"),
    "syncPast"
  ).mockResolvedValue(null);
  const health = spyOn(
    await import("../status/snapshot"),
    "snapshot"
  ).mockRejectedValue(new Error("not read here"));
  try {
    setSettings({ engine: "missing-plugin" });
    for (let n = 0; n < 6; n += 1) expect(await runNightlyCommand(7)).toBe(0);
    expect(online).not.toHaveBeenCalled();
    expect(routes).not.toHaveBeenCalled();
    expect(past).toHaveBeenCalledTimes(6);
    expect(readState(tick)).toEqual(before);
    expect(backup).toHaveBeenCalledTimes(1);
    expect(bridges).toHaveBeenCalledTimes(1);

    setSettings({ engine: "claude" });
    online.mockRejectedValueOnce(new Error("offline"));
    expect(await runNightlyCommand(7)).toBe(0);
    expect(past).toHaveBeenCalledTimes(6);
    for (let n = 0; n < 6; n += 1) expect(await runNightlyCommand(7)).toBe(0);
    expect(readState(tick)).toEqual(before);
    expect(routes).toHaveBeenCalledTimes(6);
    expect(backup).toHaveBeenCalledTimes(1);
    expect(bridges).toHaveBeenCalledTimes(1);
  } finally {
    setSettings({ engine: saved.engine ?? null });
    for (const mock of [routes, online, backup, bridges, past, health])
      mock.mockRestore();
    setSystemTime();
  }
});
