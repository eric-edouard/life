import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { writeJson } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { setSettings } from "../../core/settings";
import { deleteFromMemory } from "../../memory/delete-from-memory";
import { PERSON_VISUALS_DIR } from "../../memory/pages/person-visuals";
import { promptNameNow } from "../../memory/pages/situation-parts";
import * as peopleReads from "../../memory/people/read-people";
import {
  CORRECTIONS,
  EPISODES,
  INDEX,
  situationPath,
  UNITS,
} from "../../memory/store/memory-paths";
import { writeUnits } from "../../memory/units/unit-writer";
import * as models from "../../models/llm";
import { HISTORIES } from "../../personal/histories";
import { addOnShownDerivedOf } from "../../personal/personal-add-ons";
import { Episode } from "../../records/episode";
import { madeBy, unit } from "../../test-data/record-fixtures";
import * as rows from "./matter-rows";
import {
  drawPersonVisualsNow,
  personVisualInputNow,
  withPhoneParts,
} from "./person-visual-inputs";

// What a page is drawn from, over test-data's Test Ana and Test Bakery and a stubbed model: the pass and the phone's
// read agree, and words he deletes, hides or switches off take the drawing with them at once.

const ANA = "person:test-ana";
const BAKERY = "person:test-bakery";
const DAY = "2026-10-14";
const CHAT_EPISODE = "ep_aaaaaaaaaaaa";
const CALL_EPISODE = "ep_bbbbbbbbbbbb";
const CHAT_UNIT = "unit_aaaaaaaaaaaa";

const episode = (id: string, unitId: string): Episode => ({
  copies: [],
  day: DAY,
  end: null,
  id,
  importance: 2,
  madeBy,
  people: [{ ref: ANA, role: "with" }],
  place: null,
  schemaVersion: 1,
  start: `${DAY} 10:00`,
  title: "About the stall",
  units: [unitId],
  what: "Ana spoke of the stall.",
  within: null,
});
const story = (text: string) => {
  writeJson(join(HISTORIES, "test-ana.json"), {
    months: [],
    schemaVersion: 1,
    story: {
      built: "2026-10-20T03:00:00.000Z",
      inputs: "0123456789abcdef",
      madeBy,
      text,
      through: "2026",
    },
  });
};
const situation = () => {
  writeJson(situationPath(ANA), {
    built: "2026-10-20T03:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: { ...madeBy, prompt: promptNameNow("memory-situation.v6") },
    parts: [
      { cites: [CHAT_EPISODE], markdown: "She asked about the beacon." },
      { cites: [CALL_EPISODE], markdown: "She opens the stall in spring." },
    ],
    schemaVersion: 2,
    shown: [],
    subject: ANA,
  });
};

const people = await peopleReads.readPeople();
const inputNow = (ref = ANA) => personVisualInputNow(ref, people);
const Served = z.object({
  visual: z.object({ html: z.string() }).optional(),
});
/** The parts `personNowOf` would send, and what his phone gets beside them. */
const served = async (ref = ANA) => {
  const input = await inputNow(ref);
  const parts =
    input?.texts.find((t) => t.label === "situation")?.passages ?? [];
  return Served.parse(
    await withPhoneParts({ ref, situation: parts }, () => Promise.resolve(true))
  );
};

let ask = spyOn(models, "askOnce");
beforeEach(async () => {
  ask = spyOn(models, "askOnce").mockResolvedValue({
    visual: { fallback: "The stall", html: "<p>The stall</p>" },
  });
  setSettings({ sources: ["whatsapp", "voice"] });
  await writeUnits(
    [DAY],
    [
      unit({
        date: DAY,
        id: CHAT_UNIT,
        people: ["person:me", ANA],
        refs: ["m1"],
        source: "whatsapp",
      }),
      unit({
        date: DAY,
        id: "unit_bbbbbbbbbbbb",
        key: "call-1",
        people: ["person:me", ANA],
        refs: ["m2"],
        source: "voice",
      }),
    ]
  );
  appendJsonl(join(EPISODES, `${DAY}.jsonl`), Episode, [
    episode(CHAT_EPISODE, CHAT_UNIT),
    episode(CALL_EPISODE, "unit_bbbbbbbbbbbb"),
  ]);
  situation();
});
afterEach(() => {
  ask.mockRestore();
  setSettings({ memory: null, personal: null });
  for (const path of [
    CORRECTIONS,
    EPISODES,
    HISTORIES,
    INDEX,
    PERSON_VISUALS_DIR,
    situationPath(ANA),
    UNITS,
  ]) {
    rmSync(path, { force: true, recursive: true });
  }
});

test("what the pass drew is what his phone is served, with nothing hidden, a source hidden, and a story shown", async () => {
  expect((await drawPersonVisualsNow()).generated).toBe(1);
  expect((await served()).visual?.html).toBe("<p>The stall</p>");

  setSettings({ memory: { hiddenSources: ["whatsapp"] } });
  expect((await served()).visual).toBeUndefined();
  await drawPersonVisualsNow();
  expect(JSON.stringify(ask.mock.calls.at(-1))).not.toContain("beacon");
  expect((await served()).visual).toBeDefined();

  setSettings({
    memory: null,
    personal: { histories: { from: "2024-01" } },
  });
  story("You met at a market.");
  situation();
  expect((await inputNow())?.texts.map((t) => t.label)).toEqual([
    "situation",
    "story",
  ]);
  await drawPersonVisualsNow();
  expect((await served()).visual).toBeDefined();
  expect(ask).toHaveBeenCalledTimes(3);
});

test("a message he deletes takes the drawing made from it before any pass runs, and the next pass its file", async () => {
  await drawPersonVisualsNow();
  expect((await served()).visual).toBeDefined();
  const request = { refs: [CHAT_UNIT], said: "forget that chat" };
  const preview = await deleteFromMemory(request, { addOnShownDerivedOf });
  await deleteFromMemory(
    { ...request, confirm: "confirm" in preview ? preview.confirm : "" },
    { addOnShownDerivedOf }
  );
  expect((await served()).visual).toBeUndefined();
  expect(JSON.stringify((await inputNow()) ?? {})).not.toContain("beacon");

  ask.mockResolvedValue({ visual: null });
  await drawPersonVisualsNow();
  const file = join(PERSON_VISUALS_DIR, "test-ana.json");
  expect(existsSync(file) ? await Bun.file(file).text() : "").not.toContain(
    "The stall"
  );
});

test("switching the histories add-on off takes the drawing that held the story", async () => {
  setSettings({ personal: { histories: { from: "2024-01" } } });
  story("You met at a market.");
  situation();
  await drawPersonVisualsNow();
  expect((await served()).visual).toBeDefined();
  setSettings({ personal: null });
  expect((await served()).visual).toBeUndefined();
});

test("nothing is drawn of him, of someone who reads as another now, or of someone with a story alone", async () => {
  expect(
    await personVisualInputNow("person:me", people, [
      { cites: [], markdown: "You are well." },
    ])
  ).toBeUndefined();
  expect(
    await personVisualInputNow("person:old-ana", {
      ...people,
      refOf: () => ANA,
    })
  ).toBeUndefined();
  setSettings({ personal: { histories: { from: "2024-01" } } });
  story("You met at a market.");
  rmSync(situationPath(ANA));
  expect(await inputNow()).toBeUndefined();
});

test("an organization with a project's text alone is drawn once, and again when that text changes", async () => {
  rmSync(situationPath(ANA));
  let markdown = "The shop is quoting the ovens.";
  const withProject = {
    ...people,
    truth: {
      ...people.truth,
      organizations: people.truth.organizations.map((o) =>
        `person:${o.id}` === BAKERY ? { ...o, projects: ["ovens"] } : o
      ),
    },
  };
  const noRows = await rows.readMatterRowsNow();
  const spies = [
    spyOn(peopleReads, "readPeople").mockResolvedValue(withProject),
    // The page's own read, which leaves out what he deleted or hid.
    spyOn(rows, "readMatterRowsNow").mockImplementation(() =>
      Promise.resolve({
        ...noRows,
        project: {
          goal: undefined,
          id: "ovens",
          name: "New ovens",
          situation: markdown ? [{ cites: [], markdown }] : [],
          status: "active",
        },
      })
    ),
  ];
  try {
    const bakery = async () =>
      Served.parse(
        await withPhoneParts({ ref: BAKERY, situation: [] }, () =>
          Promise.resolve(true)
        )
      ).visual;
    await drawPersonVisualsNow();
    await drawPersonVisualsNow();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(ask.mock.calls)).toContain("New ovens");
    expect(await bakery()).toBeDefined();
    markdown = "The ovens are in.";
    expect(await bakery()).toBeUndefined();
    await drawPersonVisualsNow();
    expect(await bakery()).toBeDefined();
    // Every step he hid is out of the page's read: the drawing goes with them.
    markdown = "";
    expect(await bakery()).toBeUndefined();
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});
