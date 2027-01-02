import { afterEach, expect, test as it, spyOn } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { isSectionOn } from "../../core/add-ons";
import { writeJson } from "../../core/files";
import { setSettings, settings } from "../../core/settings";
import { OWNER } from "../../memory/identity/read-truth";
import { layoutOf } from "../../memory/pages/page-format";
import { readSituationNow } from "../../memory/pages/situation-reads";
import { readPeople } from "../../memory/people/read-people";
import * as run from "../../memory/runs/run";
import { INDEX, situationPath } from "../../memory/store/memory-paths";
import * as sources from "../../memory/units/sources";
import { PROVIDERS } from "../../models/llm";
import { promptNameOf } from "../../models/prompt-parts";
import {
  histories,
  historyPath,
  readHistoryWork,
  readStoryText,
} from "../../personal/histories";
import { personalParts } from "../../personal/person-parts";
import {
  ADD_ON_STEPS,
  addOnInputsNow,
  PERSONAL_ADD_ONS,
  situationReadingsNow,
} from "../../personal/personal-add-ons";
import {
  personaPath,
  personas,
  readPersonaReadings,
} from "../../personal/personas";
import { buildIndex } from "../../test-data/build-index";
import { hostObserverReaders } from "../matters/observer-readers";
import { processingStepOf } from "../night/processing-steps";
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
it("addons-off-means-off: disabled CLI and step producers neither read sources nor start a model, and reads hide persona and story output", async (): Promise<void> => {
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
  const promptWithHistories = promptNameOf("memory-situation.v6");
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
    expect(await personas()).toMatchObject({
      failed: 0,
      written: 0,
    });
    expect(
      await readHistoryWork(await readPeople(), {
        from: "2026-01",
        today: "2026-11-10",
      })
    ).toBeNull();
    expect(
      await histories({
        commit: () => undefined,
        counts: { calls: 0, months: 0, people: 0, tokens: 0 },
        readAt: new Date("2026-11-10T00:00:00.000Z"),
        today: "2026-11-10",
        work: [],
      })
    ).toStrictEqual({ failed: 0, months: 0, stories: 0 });
    expect(began).not.toHaveBeenCalled();
    expect(readTables).not.toHaveBeenCalled();

    // Dry-run estimate (`histories --from YYYY-MM` without `--force`) stays allowed while off without starting a model.
    expect(
      await runCommander(buildMemoryCommand, ["histories", "--from", "2026-01"])
    ).toBe(0);
    expect(began).not.toHaveBeenCalled();

    // Reads hide personas, story, person parts, and story-citing situation parts (keeping non-story situation parts).
    expect(readPersonaReadings(REF, "2026-11-10")).toBeUndefined();
    expect(readStoryText(REF)).toBeUndefined();
    expect(personalParts()).toStrictEqual({});
    expect(
      readSituationNow(
        REF,
        [{ id: EP, people: [{ ref: REF }] }],
        (r) => r,
        situationReadingsNow().extraLiveOf
      ).map((p) => p.markdown)
    ).toStrictEqual(["Caught up last week."]);

    // Turning add-ons back ON surfaces stored data cleanly without anything having been deleted.
    setSettings({
      personal: { histories: { from: "2024-01" }, personas: {} },
    });
    expect(readPersonaReadings(REF, "2026-11-10")).toHaveLength(1);
    expect(readStoryText(REF)).toBe("Close friends since 2019.");
  } finally {
    quota.mockRestore();
    began.mockRestore();
    readTables.mockRestore();
  }
});

it("hostObserverReaders search surfaces story-backed situation parts while histories is on and hides them when off", async (): Promise<void> => {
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
      prompt: promptNameOf("memory-situation.v6"),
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

const NIGHT_DEPS = { people: readPeople };

// Regression case: addons-off-every-entry-point (each add-on, off, through the CLI, its night step and the reads: no model, no source read, nothing shown).
it("addons-off-every-entry-point: every add-on in PERSONAL_ADD_ONS, off, starts no model, reads no source and shows nothing", async (): Promise<void> => {
  setSettings({ personal: null });
  // The CLI waits on the spending guard first (`spendsOnCli`): no installed provider's quota is read.
  const quota = spyOn(PROVIDERS.claude, "quota").mockResolvedValue(undefined);
  const began = spyOn(run, "begin");
  const readTables = spyOn(sources, "tables");
  try {
    const pageAddOns = Object.entries(PERSONAL_ADD_ONS).flatMap(
      ([addOn, spec]) =>
        spec.kind === "page" ? [[addOn, spec.sections] as const] : []
    );
    expect(
      pageAddOns.map(([addOn, sections]) => [
        addOn,
        sections.filter(isSectionOn),
      ])
    ).toStrictEqual(pageAddOns.map(([addOn]) => [addOn, []]));
    for (const [addOn, spec] of Object.entries(PERSONAL_ADD_ONS)) {
      if (spec.kind === "page") {
        continue;
      }
      await expect(
        runCommander(buildMemoryCommand, [spec.step])
      ).rejects.toThrow(`the \`${addOn}\` add-on is off`);
      const step = ADD_ON_STEPS.find((s) => s.name === spec.step);
      const ctx = { now: new Date("2026-11-10T12:00:00.000Z") };
      if (step && "prepare" in step) {
        await step.prepare(ctx, NIGHT_DEPS);
      }
      expect(await processingStepOf(spec.step).run(ctx)).toMatchObject({
        failed: 0,
      });
    }
    expect(addOnInputsNow().parts).toStrictEqual([]);
    expect(personalParts()).toStrictEqual({});
    expect(began).not.toHaveBeenCalled();
    expect(readTables).not.toHaveBeenCalled();
  } finally {
    quota.mockRestore();
    began.mockRestore();
    readTables.mockRestore();
  }
});

/** What the core shows of `ref` and the owner: its situation, the person parts, the pages' layouts. */
const coreReadsOf = (ref: string) => ({
  layouts: [layoutOf(OWNER), layoutOf(ref, true)],
  parts: Object.keys(personalParts()),
  situation: readSituationNow(
    ref,
    [{ id: EP, people: [{ ref }] }],
    (r) => r,
    addOnInputsNow().situation.extraLiveOf
  ).map((p) => p.markdown),
});

// Regression case: addons-off-again-core-unchanged (an add-on's stored output, once it is off again, changes nothing the core shows).
it("addons-off-again-core-unchanged: with every add-on off again, stored add-on output leaves the core's reads as a never-on twin's", (): void => {
  writeJson(situationPath(REF), {
    built: "2026-11-05T00:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: {
      engine: "claude",
      model: "m",
      prompt: promptNameOf("memory-situation.v6"),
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
  setSettings({ personal: null });
  const neverOn = coreReadsOf(REF);
  // On: the add-ons store their output.
  setSettings({
    personal: {
      aboutMe: {},
      histories: { from: "2024-01" },
      personas: {},
      relationships: {},
    },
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
  expect(coreReadsOf(REF)).not.toStrictEqual(neverOn);
  // Off again: the stored output stays, and the core reads as if it never was.
  setSettings({ personal: null });
  expect(coreReadsOf(REF)).toStrictEqual(neverOn);
});
