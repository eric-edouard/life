import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { writeJson } from "../../core/files";
import { setSettings, settings } from "../../core/settings";
import { readSituationNow } from "../../memory/pages/situations";
import { readPeople } from "../../memory/people/read-people";
// biome-ignore lint/performance/noNamespaceImport: test spies on run.begin
import * as run from "../../memory/runs/run";
import { buildIndex } from "../../memory/search/index-writer";
import { INDEX, situationPath } from "../../memory/store/memory-paths";
// biome-ignore lint/performance/noNamespaceImport: test spies on source readers
import * as sources from "../../memory/units/sources";
import { PROVIDERS } from "../../models/llm";
import { promptNameOf } from "../../models/prompt-parts";
import {
  histories,
  historyPath,
  readHistoryWork,
  storyTextOf,
} from "../../personal/histories";
import { personalParts } from "../../personal/person-parts";
import { situationReadingsNow } from "../../personal/personal-add-ons";
import {
  personaPath,
  personaReadingsOf,
  personas,
} from "../../personal/personas";
import { hostObserverReaders } from "../matters/observer-readers";
import { runCommander } from "./cli-output";
import { buildMemoryCommand } from "./memory-command";

const REF = "person:test-off-means-off";
const EP = "ep_111111111111";

const savedPersonal = settings().personal;
afterEach(() => {
  setSettings({ personal: savedPersonal ?? null });
  rmSync(personaPath(REF), { force: true });
  rmSync(historyPath(REF), { force: true });
  rmSync(situationPath(REF), { force: true });
});

// Regression case: addons-off-means-off (CLI personas/histories ran and spent quota while off; situations surfaced story cites while histories was off).
test("addons-off-means-off: disabled CLI and step producers neither read sources nor start a model, and reads hide persona and story output", async () => {
  setSettings({ personal: null });
  writeJson(personaPath(REF), {
    built: "2026-11-01T00:00:00.000Z",
    gist: "Warm and direct.",
    inputs: "abc",
    lines: [
      {
        facet: "traits",
        quotes: [
          {
            at: "2026-10-01T10:00:00.000Z",
            text: "Let's keep it simple.",
          },
        ],
        text: "Prefers directness.",
      },
    ],
    madeBy: {
      engine: "claude",
      model: "m",
      prompt: "memory-persona.v1",
      run: "r",
    },
    page: REF,
    schemaVersion: 2,
  });
  writeJson(historyPath(REF), {
    months: [],
    schemaVersion: 1,
    story: {
      built: "2026-11-01T00:00:00.000Z",
      inputs: "abc",
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: "memory-history-story.v1",
        run: "r",
      },
      text: "Close friends since 2019.",
      through: "2025",
    },
  });
  // Situation made while histories was on: turning histories off hides the whole stored situation AND story cites.
  setSettings({ personal: { histories: { from: "2024-01" } } });
  const promptWithHistories = promptNameOf("memory-situation.v5");
  writeJson(situationPath(REF), {
    built: "2026-11-05T00:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: {
      engine: "claude",
      model: "m",
      prompt: promptWithHistories,
      run: "r",
    },
    parts: [
      { cites: [EP], markdown: "Caught up last week." },
      { cites: [REF, `${REF}/story`], markdown: "Friends since 2019." },
    ],
    schemaVersion: 2,
    shown: [],
    subject: REF,
  });
  // Sanity: while histories is ON, both parts show.
  expect(
    readSituationNow(
      REF,
      [{ id: EP, people: [{ ref: REF }] }],
      (r) => r,
      situationReadingsNow().extraLiveOf
    )
  ).toHaveLength(2);

  // Now switch every add-on OFF.
  setSettings({ personal: null });
  const quota = spyOn(PROVIDERS.claude, "quota").mockResolvedValue(undefined);
  const began = spyOn(run, "begin");
  const readTables = spyOn(sources, "tables");
  try {
    // CLI personas & histories --force (or bare histories) refuse without reading sources or invoking a model.
    await expect(
      runCommander(buildMemoryCommand, ["personas"])
    ).rejects.toThrow("the `personas` add-on is off");
    await expect(
      runCommander(buildMemoryCommand, ["histories"])
    ).rejects.toThrow("the `histories` add-on is off");
    await expect(
      runCommander(buildMemoryCommand, [
        "histories",
        "--from",
        "2026-01",
        "--force",
      ])
    ).rejects.toThrow("the `histories` add-on is off");

    // Direct step calls also self-gate before any source read or model start.
    expect(
      await personas({ events: [], failed: [], since: new Date(0) })
    ).toMatchObject({
      failed: 0,
      written: 0,
    });
    expect(
      await readHistoryWork(
        { people: await readPeople(), withPeople: { events: [], failed: [] } },
        {
          from: "2026-01",
          today: "2026-11-10",
        }
      )
    ).toBeNull();
    expect(
      await histories({
        counts: { calls: 0, months: 0, people: 0, tokens: 0 },
        today: "2026-11-10",
        work: [],
      })
    ).toEqual({ failed: 0, months: 0, stories: 0 });
    expect(began).not.toHaveBeenCalled();
    expect(readTables).not.toHaveBeenCalled();

    // Dry-run estimate (`histories --from YYYY-MM` without `--force`) stays allowed while off without starting a model.
    expect(
      await runCommander(buildMemoryCommand, ["histories", "--from", "2026-01"])
    ).toBe(0);
    expect(began).not.toHaveBeenCalled();

    // Reads hide personas, story, person parts, and story-citing situation parts (keeping non-story situation parts).
    expect(personaReadingsOf(REF, "2026-11-10")).toBeUndefined();
    expect(storyTextOf(REF)).toBeUndefined();
    expect(personalParts()).toEqual({});
    expect(
      readSituationNow(
        REF,
        [{ id: EP, people: [{ ref: REF }] }],
        (r) => r,
        situationReadingsNow().extraLiveOf
      ).map((p) => p.markdown)
    ).toEqual(["Caught up last week."]);

    // Turning add-ons back ON surfaces stored data cleanly without anything having been deleted.
    setSettings({
      personal: { histories: { from: "2024-01" }, personas: {} },
    });
    expect(personaReadingsOf(REF, "2026-11-10")).toHaveLength(1);
    expect(storyTextOf(REF)).toBe("Close friends since 2019.");
  } finally {
    quota.mockRestore();
    began.mockRestore();
    readTables.mockRestore();
  }
});

test("hostObserverReaders search surfaces story-backed situation parts while histories is on and hides them when off", async () => {
  const ana = "person:test-ana";
  setSettings({ personal: { histories: { from: "2024-01" } } });
  mkdirSync(dirname(INDEX), { recursive: true });
  buildIndex([], INDEX, {
    corrections: [],
    live: new Set(),
    retired: new Map(),
    standing: new Map(),
  });
  writeJson(historyPath(ana), {
    months: [],
    schemaVersion: 1,
    story: {
      built: "2026-11-01T00:00:00.000Z",
      inputs: "abc",
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: "memory-history-story.v1",
        run: "r",
      },
      text: "Close friends since 2019.",
      through: "2025",
    },
  });
  writeJson(situationPath(ana), {
    built: "2026-11-05T00:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: {
      engine: "claude",
      model: "m",
      prompt: promptNameOf("memory-situation.v5"),
      run: "r",
    },
    parts: [
      { cites: [ana], markdown: "Ana runs the shop." },
      { cites: [ana, `${ana}/story`], markdown: "Friends since 2019." },
    ],
    schemaVersion: 2,
    shown: [],
    subject: ana,
  });
  const embed = spyOn(
    await import("../../memory/search/vectors"),
    "embedQuery"
  ).mockResolvedValue({});
  try {
    const withOn = await hostObserverReaders().search({
      kind: "search",
      query: "test ana",
    });
    expect(withOn.status).toBe("ok");
    expect(String(withOn.payload)).toContain("Friends since 2019.");
    expect(String(withOn.payload)).toContain("Ana runs the shop.");

    setSettings({ personal: null });
    const withOff = await hostObserverReaders().search({
      kind: "search",
      query: "test ana",
    });
    expect(withOff.status).toBe("ok");
    expect(String(withOff.payload)).not.toContain("Friends since 2019.");
    expect(String(withOff.payload)).toContain("Ana runs the shop.");
  } finally {
    embed.mockRestore();
    rmSync(historyPath(ana), { force: true });
    rmSync(situationPath(ana), { force: true });
    rmSync(INDEX, { force: true });
  }
});
