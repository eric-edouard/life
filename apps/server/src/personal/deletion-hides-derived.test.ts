import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import * as clocks from "../core/clock";
import { writeJson } from "../core/files";
import { setSettings } from "../core/settings";
import {
  communicationStylePath,
  couldStyleHoldUnit,
  readStyleOf,
  styleForChat,
} from "../memory/communication-styles/communication-style-read";
import { readCorrections } from "../memory/corrections/corrections";
import { deleteFromMemory } from "../memory/delete-from-memory";
import { storeReply } from "../memory/people/store-reply";
import { readDayRecord } from "../memory/reads/read-day";
import {
  COMMUNICATION_STYLES,
  CORRECTIONS,
  READ_REPLIES,
  UNITS,
} from "../memory/store/memory-paths";
import { writeUnits } from "../memory/units/unit-writer";
import type { ModelAnalysisResult } from "../records/model-analysis-result";
import { DAY_RECORD_READ } from "../records/model-analysis-result";
import { unit } from "../test-data/record-fixtures";
import { addOnShownDerivedOf } from "./personal-add-ons";
import { PERSONAS, personaShownKeyOf } from "./personas";

// regression case: deletion-hides-derived. What Life wrote from his words (a style's quotes, a day's record, someone's
// persona) goes with the words he deletes. Made-up people and lines throughout.

const DAY = "2026-10-14";
const BUILT = "2026-10-20T03:00:00.000Z";
const NOW = new Date("2026-10-25T09:00:00.000Z");
const HER = "person:test-ana";
const CHAT = "chat:whatsapp|120363@g.us";

const styleOf = (page: string, built = BUILT) => ({
  built,
  inputs: "0123456789abcdef",
  lines: [
    {
      kind: null,
      quotes: [{ at: `${DAY}T10:00:00.000Z`, text: "the secret beacon" }],
      text: "Short lines.",
      writer: "them",
    },
  ],
  madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
  page,
  schemaVersion: 2,
});
const recordOf = (day: string, at: string) =>
  ({
    at,
    day,
    inputs: "0".repeat(16),
    madeBy: {
      engine: "claude",
      model: "m",
      prompt: "memory-day-record.v2",
      run: "r",
    },
    messages: ["ep_000000000001"],
    promptDigest: "0".repeat(16),
    read: DAY_RECORD_READ,
    reply: {
      headline: "A day",
      links: [],
      people: [],
      places: [],
      projects: [],
      summary: "Ana told you about the secret beacon.",
    },
    schemaVersion: 1,
    starts: [0],
  }) as ModelAnalysisResult;

afterEach(() => {
  for (const path of [
    COMMUNICATION_STYLES,
    CORRECTIONS,
    PERSONAS,
    READ_REPLIES,
    UNITS,
  ]) {
    rmSync(path, { force: true, recursive: true });
  }
});

test("a deleted chat message takes the persona, the style and the day's record it could be in, and leaves the others", async () => {
  const clock = spyOn(clocks, "clock").mockReturnValue(NOW);
  setSettings({ sources: ["whatsapp"] });
  try {
    const id = "unit_00000000beac";
    const before = [HER, "person:test-ben", CHAT];
    for (const page of before) {
      writeJson(communicationStylePath(page), styleOf(page));
    }
    writeJson(join(PERSONAS, "test-ana.json"), {});
    writeJson(join(PERSONAS, "test-ben.json"), {});
    await writeUnits(
      [DAY],
      [
        unit({
          date: DAY,
          end: `${DAY}T10:20:00.000Z`,
          id,
          key: "491700000001@s.whatsapp.net",
          // As stored: the source's own name for her, never her page's id.
          people: ["person:me", "unknown:Test Ana"],
          refs: ["m1"],
          source: "whatsapp",
          start: `${DAY}T10:00:00.000Z`,
        }),
      ]
    );
    for (const day of [DAY, "2026-10-17", "2026-10-18"]) {
      storeReply(recordOf(day, BUILT), `${day}T00:00:00.000Z`);
    }
    expect(readStyleOf(HER)).toBeDefined();
    expect(readDayRecord(DAY)).toBeDefined();

    const ask = { refs: [id], said: "forget that chat" };
    const preview = await deleteFromMemory(ask, { addOnShownDerivedOf });
    const confirm = "confirm" in preview ? preview.confirm : "";
    await deleteFromMemory({ ...ask, confirm }, { addOnShownDerivedOf });

    const deleted = readCorrections().find((c) => c.kind === "deleted");
    expect(deleted?.shown).toContain(personaShownKeyOf(HER));
    expect(deleted?.shown).not.toContain(personaShownKeyOf("person:test-ben"));
    expect(readStyleOf(HER)).toBeUndefined();
    expect(JSON.stringify(styleForChat(HER, () => []))).not.toContain("beacon");
    expect(readStyleOf("person:test-ben")).toBeDefined();
    expect(readStyleOf(CHAT)).toBeDefined();
    // The three days after were shown its record; the fourth was not.
    expect(readDayRecord(DAY)).toBeUndefined();
    expect(readDayRecord("2026-10-17")).toBeUndefined();
    expect(readDayRecord("2026-10-18")).toBeDefined();

    // Made again since, they show again.
    const later = "2026-10-26T03:00:00.000Z";
    writeJson(communicationStylePath(HER), styleOf(HER, later));
    storeReply(recordOf(DAY, later), `${DAY}T00:00:00.000Z`);
    expect(readStyleOf(HER)).toBeDefined();
    expect(readDayRecord(DAY)).toBeDefined();
  } finally {
    clock.mockRestore();
  }
});

test("a style is hidden when a unit could be in it: its chat, its person, or no telling whose", () => {
  const chatDay = (people: string[], key = "49170@s.whatsapp.net") =>
    unit({ key, people, source: "whatsapp" });
  expect(couldStyleHoldUnit(HER, chatDay([HER]))).toBe(true);
  expect(couldStyleHoldUnit(HER, chatDay(["person:test-ben"]))).toBe(false);
  // His own messages alone don't say to whom.
  expect(couldStyleHoldUnit(HER, chatDay(["person:me"]))).toBe(true);
  expect(couldStyleHoldUnit(CHAT, chatDay([HER], "120363@g.us"))).toBe(true);
  expect(couldStyleHoldUnit(CHAT, chatDay([HER]))).toBe(false);
  const mail = unit({ people: ["person:test-ben"], source: "gmail" });
  expect(couldStyleHoldUnit(HER, mail)).toBe(true);
  expect(couldStyleHoldUnit("mail:shop@example.com", mail)).toBe(true);
  expect(couldStyleHoldUnit(CHAT, mail)).toBe(false);
  // A style reads no recording.
  expect(couldStyleHoldUnit(HER, unit({ people: [HER] }))).toBe(false);
});
