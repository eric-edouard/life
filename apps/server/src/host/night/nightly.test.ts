import { afterAll, expect, spyOn, test } from "bun:test";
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
import { DAY } from "../../core/clock";
import { LOG_DIR } from "../../core/log";
import { setSettings, settings } from "../../core/settings";
import {
  isCitedOnlyByFrozen,
  standingReadings,
} from "../../memory/corrections/status-folds";
import { observationsNow } from "../../memory/observations/observations-now";
import { placed } from "../../memory/pages/page-format";
import { forReaders } from "../../memory/pages/status-inputs";
import { pagedNow } from "../../memory/people/closeness";
import { readPeople } from "../../memory/people/read-people";
import { runId } from "../../memory/runs/run-ids";
import { scheduleAt } from "../../memory/runs/schedule";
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
import {
  dropOld,
  markedSince,
  nightly,
  readDecisionsFor,
  runNight,
  whatIsNew,
} from "./nightly";
import { runSpokenConversations } from "./processing-steps";

// Quota is a provider boundary; these tests exercise the night without invoking an installed CLI.
const quota = spyOn(PROVIDERS.claude, "quota").mockResolvedValue(undefined);
afterAll(() => quota.mockRestore());

test("each marked unit is listed once read since the last night, with the observations citing its marked lines", () => {
  const u = unit({ marked: ["j:1@a", "j:2@a"] });
  const built = [
    { messages: [], text: "", unit: u },
    { messages: [], text: "", unit: unit({ id: "unit_000000000002" }) },
  ];
  const read = (at: string, id = u.id, unitHash = u.hash) =>
    ({ at, unit: id, unitHash }) as Extracted;
  const latest = (...lines: Extracted[]) => standingReadings(lines);
  const held = {
    source: { channel: "voice", ref: "j:2@a" },
    text: "He will vote for the stones.",
  } as Observation;
  const since = "2026-10-10T02:00:00.000Z";
  const after = latest(
    read("2026-10-10T13:00:00.000Z"),
    read("2026-10-10T13:00:00.000Z", "unit_000000000002")
  );
  expect(
    markedSince(built, after, since, [held]).map((m) => m.relation)
  ).toEqual(["Shop repairs → He will vote for the stones."]);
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
  ).toEqual([]);
  expect(
    markedSince(built, latest(read("2026-10-09T13:00:00.000Z")), since, [held])
  ).toEqual([]);
});

test("while another install's watcher runs on this Mac, a tick does nothing", async () => {
  const locks = await import("../../core/lock");
  const live = spyOn(locks, "holder").mockReturnValue({
    note: "/elsewhere/state",
    pid: String(process.pid),
    since: new Date("2026-11-01T00:00:00Z"),
  });
  const said = spyOn(console, "log");
  try {
    expect(await nightly(7)).toBe(0);
    expect(said.mock.calls.flat().join(" ")).toContain(
      "another Life runs here"
    );
  } finally {
    said.mockRestore();
    live.mockRestore();
  }
});

test("offline (his model provider unreachable), a tick runs nothing", async () => {
  const offline = spyOn(globalThis, "fetch").mockRejectedValue(
    new TypeError("fetch failed")
  );
  const said = spyOn(console, "log");
  try {
    expect(await nightly(7)).toBe(0);
    expect(said.mock.calls.flat().join(" ")).toContain("offline: no tick");
  } finally {
    said.mockRestore();
    offline.mockRestore();
  }
});

test("the night drops run and eval folders past 30 days and log days past a year, nothing newer", async () => {
  const now = new Date("2026-11-05T03:00:00Z");
  const run = (name: string, age: number, folder = "runs") => {
    const dir = join(OUT, folder, name);
    mkdirSync(dir, { recursive: true });
    const t = (now.getTime() - age * DAY) / 1000;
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
    expect([old, kept, oldEval, keptEval].map((d) => existsSync(d))).toEqual([
      false,
      true,
      false,
      true,
    ]);
    expect(existsSync(join(LOG_DIR, "2025-11-04.jsonl"))).toBe(false);
    expect(existsSync(join(LOG_DIR, "2025-11-05.jsonl"))).toBe(true);
  } finally {
    rmSync(join(OUT, "runs"), { force: true, recursive: true });
    rmSync(join(OUT, "evals"), { force: true, recursive: true });
    rmSync(join(LOG_DIR, "2025-11-05.jsonl"), { force: true });
  }
});

test("the night skips publishUnits when a source failed and publishes before episodes when all succeed", async () => {
  const stopped = new Error("stopped after extract");
  const mods = {
    contacts: await import("../../memory/people/contact-people"),
    episodes: await import("../../memory/episodes/episodes"),
    extract: await import("../../memory/observations/extract"),
    gather: await import("../../memory/units/gather"),
    index: await import("../../memory/search/index-writer"),
    matters: await import("../../memory/matters/matters"),
    models: await import("../../models/llm"),
    recorded: await import("../../memory/units/recorded-days"),
    settings: await import("../../core/settings"),
    who: await import("../../memory/people/read-people"),
    writer: await import("../../memory/units/unit-writer"),
  };
  const none = { failed: 0 } as never;
  const gathered = spyOn(mods.gather, "gather").mockResolvedValue({
    failed: ["mail"],
  } as never);
  const published = spyOn(mods.writer, "publishUnits").mockResolvedValue(
    undefined as never
  );
  const spies = [
    spyOn(mods.settings, "settings").mockReturnValue({
      engine: "claude",
    } as never),
    spyOn(mods.who, "readPeople").mockResolvedValue({} as never),
    gathered,
    spyOn(mods.episodes, "episodes").mockResolvedValue(none),
    spyOn(mods.extract, "extract").mockResolvedValue(none),
    spyOn(mods.index, "reindex").mockResolvedValue(undefined as never),
    spyOn(mods.contacts, "writeContactPeople").mockReturnValue(
      undefined as never
    ),
    spyOn(mods.recorded, "writeRecordedDays").mockRejectedValue(stopped),
    spyOn(mods.models, "isOnline").mockResolvedValue(false),
  ];
  const records = spyOn(mods.matters, "readMatterRecords").mockResolvedValue(
    {} as never
  );
  const tick = scheduleAt(new Date("2026-11-05T03:00:00Z"), "UTC");
  try {
    // A source failed: no units are published.
    await runNight(7, tick, true);
    expect(published).not.toHaveBeenCalled();
    // None failed: the night publishes the units, then the episodes step reads the days.
    gathered.mockResolvedValue({ failed: [] } as never);
    await runNight(7, tick, true);
    expect(published).toHaveBeenCalledTimes(1);
    expect(published.mock.invocationCallOrder[0]).toBeLessThan(
      (
        mods.episodes.episodes as unknown as {
          mock: { invocationCallOrder: number[] };
        }
      ).mock.invocationCallOrder.at(-1) as number
    );
  } finally {
    published.mockRestore();
    records.mockRestore();
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});

test("checks that cannot be read are logged and the report has none: the night is not failed", async () => {
  const mods = await import("../../memory/decisions/decisions");
  const broke = spyOn(mods, "decisionsNow").mockRejectedValue(
    new Error("boom")
  );
  const errors: [string, unknown][] = [];
  try {
    const list = await readDecisionsFor({
      error: (e: Error, extra?: unknown) => {
        errors.push([e.message, extra]);
      },
    } as never);
    expect(list).toEqual([]);
    expect(errors).toEqual([["boom", { step: "memory.nightly.checks" }]]);
  } finally {
    broke.mockRestore();
  }
});

// His word of 16 Nov 2026: "is this done?" is load. The email never asks an ending check; every other check stays.
test("the report's checks leave out the ending checks, keep every other one", async () => {
  const mods = await import("../../memory/decisions/decisions");
  const of = (kind: "ending" | "person", ref: string) =>
    ({ group: kind, guess: ref, kind, ref }) as never;
  const listed = spyOn(mods, "decisionsNow").mockResolvedValue([
    of("ending", "obs_000000000001"),
    of("person", "person:zed"),
  ]);
  try {
    const list = await readDecisionsFor({ error: () => undefined } as never);
    expect(list.map((c) => c.ref)).toEqual(["person:zed"]);
  } finally {
    listed.mockRestore();
  }
});

// Regression case: spoken-conversations-skip-when-not-listening (#2958): no voice source listening skips spoken reads.
test("spoken-conversations-skip-when-not-listening: a voice naming that cannot read lifelog's voices is logged once under its step and the night goes on", async () => {
  const [summaries, naming, who, logs, sources] = await Promise.all([
    import("../../memory/people/conversation-summaries"),
    import("../../memory/people/voice-naming"),
    import("../../memory/people/read-people"),
    import("../../core/log"),
    import("../../memory/units/sources"),
  ]);
  const listening = spyOn(sources, "listening").mockReturnValue(false);
  const spies = [
    listening,
    spyOn(who, "readPeople").mockResolvedValue({} as never),
    spyOn(summaries, "readConversationSummaryWork").mockResolvedValue({
      counts: { conversations: 0, parts: 0 },
      parts: [],
    } as never),
    spyOn(summaries, "conversationSummaries").mockResolvedValue(
      undefined as never
    ),
    spyOn(naming, "readVoiceNamingWork").mockRejectedValue(
      new Error("voice naming needs a newer voice server")
    ),
  ];
  const logged = spyOn(logs, "log").mockImplementation(
    (() => undefined) as never
  );
  const before = settings().voiceNaming;
  setSettings({ voiceNaming: true });
  try {
    await runSpokenConversations(new Date());
    expect(spies[1]).not.toHaveBeenCalled();
    listening.mockReturnValue(true);
    await runSpokenConversations(new Date());
    expect(logged.mock.calls).toEqual([
      [
        "run.error",
        {
          error: "voice naming needs a newer voice server",
          errorType: "Error",
          step: "memory.voice-naming",
        },
      ],
    ]);
  } finally {
    setSettings({ voiceNaming: before });
    logged.mockRestore();
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});

test("a night with no source runs clean", () => {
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
    const entry = join(import.meta.dir, "../../desk/life-entry.ts");
    const init = Bun.spawnSync(
      ["bun", entry, "init", "--name", "Ada Example", "--engine", "openrouter"],
      // Bounded: a synchronous spawn holds the test's own timeout off until it returns.
      { env, timeout: 25_000 }
    );
    expect(init.exitCode).toBe(0);
    // No source, and a voice server that never answers: the night reads nothing and writes no call.
    const settingsFile = join(folder, "state", "settings.json");
    writeFileSync(
      settingsFile,
      JSON.stringify({
        ...JSON.parse(readFileSync(settingsFile, "utf8")),
        sources: [],
        voice: { url: "http://127.0.0.1:9" },
      })
    );
    const night = Bun.spawnSync(
      ["bun", entry, "memory", "nightly", "--force"],
      { env, timeout: 30_000 }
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

test("case night-order, look-2-lone-step-never-read: held arrivals and the sweep run after extract and before the matters are read, the lock let go meanwhile", async () => {
  const [lock, mods] = [
    await import("../../memory/store/memory-lock"),
    {
      arrival: await import("../../memory/matters/matter-arrival"),
      contacts: await import("../../memory/people/contact-people"),
      episodes: await import("../../memory/episodes/episodes"),
      extract: await import("../../memory/observations/extract"),
      gather: await import("../../memory/units/gather"),
      icons: await import("../../memory/matters/pick-icons"),
      log: await import("../../core/log"),
      matterSituations: await import("../../memory/matters/matter-situations"),
      matters: await import("../../memory/matters/matters"),
      models: await import("../../models/llm"),
      projects: await import("../../memory/pages/project-situations"),
      recorded: await import("../../memory/units/recorded-days"),
      settings: await import("../../core/settings"),
      sweep: await import("../../memory/matters/matter-sweep"),
      who: await import("../../memory/people/read-people"),
      writer: await import("../../memory/units/unit-writer"),
    },
  ];
  const order: string[] = [];
  const at = (name: string) => {
    order.push(`${name}:${lock.isLocked() ? "locked" : "free"}`);
    return Promise.resolve({ failed: 0, items: 0 } as never);
  };
  const logged = spyOn(mods.log, "log");
  const spies = [
    spyOn(mods.settings, "settings").mockReturnValue({
      desk: {},
      engine: "claude",
      sources: [],
    } as never),
    spyOn(mods.who, "readPeople").mockResolvedValue({} as never),
    spyOn(mods.gather, "gather").mockResolvedValue({ failed: [] } as never),
    spyOn(mods.writer, "publishUnits").mockResolvedValue(undefined as never),
    spyOn(mods.contacts, "writeContactPeople").mockReturnValue(
      undefined as never
    ),
    spyOn(mods.episodes, "episodes").mockImplementation(() => at("episodes")),
    spyOn(mods.extract, "extract").mockImplementation(() => at("extract")),
    spyOn(mods.arrival, "runMatterArrival").mockImplementation(() =>
      at("held")
    ),
    spyOn(mods.sweep, "sweepMatters").mockImplementation(() => at("sweep")),
    spyOn(mods.matters, "readMatterRecords").mockImplementation(() => {
      at("read records");
      return Promise.resolve({} as never);
    }),
    // The icons read the book from the records the night already read, never a second read.
    spyOn(mods.matters, "liveMatterBook").mockImplementation(() => {
      at("book from records");
      return [];
    }),
    logged,
    spyOn(mods.matters, "readMatterBookAndRecords").mockImplementation(() => {
      at("read book");
      return Promise.resolve({
        book: [],
        records: { observations: [] },
      } as never);
    }),
    spyOn(mods.icons, "pickIcons").mockImplementation(() => at("icons")),
    spyOn(mods.matterSituations, "matterSituations").mockImplementation(() =>
      at("situations")
    ),
    spyOn(mods.projects, "projectSituations").mockRejectedValue(
      new Error("logged")
    ),
    spyOn(mods.recorded, "writeRecordedDays").mockRejectedValue(
      new Error("stopped after the matters")
    ),
    spyOn(mods.models, "isOnline").mockResolvedValue(false),
  ];
  try {
    const tick = scheduleAt(new Date("2026-11-05T03:00:00Z"), "UTC");
    await lock.locked(() => runNight(7, tick, true));
    expect(order).toEqual([
      "episodes:locked",
      "extract:locked",
      "held:free",
      "sweep:free",
      "read records:locked",
      "book from records:locked",
      // The open asks, for their icons and lines.
      "read records:locked",
      "icons:locked",
      "situations:locked",
    ]);
    // The records and the icons' book were read cleanly: no error logged for either.
    const failedSteps = logged.mock.calls
      .filter(([event]) => event === "run.error")
      .map(([, line]) => (line as { step?: string }).step);
    expect(failedSteps).not.toContain("memory.matter-records");
    expect(failedSteps).not.toContain("memory.icons");
    expect(lock.isLocked()).toBe(false);
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});

test("whatisnew-same-as-before: the night's new observations, key lines, retirements and marked units read from the index equal the whole-ledger fold", async () => {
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
  ): Observation =>
    ({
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
    }) as Observation;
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
    expect(await whatIsNew(since, from, built)).toEqual(was);
  } finally {
    rmSync(OBSERVATIONS, { force: true, recursive: true });
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(EXTRACTED, { force: true });
    rmSync(SUPERSESSIONS, { force: true });
  }
});
